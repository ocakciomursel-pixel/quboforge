// SPDX-License-Identifier: Apache-2.0
// Zero-dependency HTTP server for quantum.o2io.com.tr: the QuboForge site, the
// live studio and the JSON API.
//   node server.mjs            -> http://localhost:8820
//   PORT=9000 HOST=0.0.0.0 node server.mjs
//
// Static:  /                                           -> web/index.html (home)
//          /studio/                                    -> web/studio/index.html (live studio)
//          /docs/, /research/                          -> web/<page>/index.html
//          /kesim-optimizasyonu-qubo/ and 3 more SEO pages (SITE_PAGES)
//          /sitemap.xml, /robots.txt, /assets/*         -> web/
//          /docs                                       -> 301 /docs/ (any folder with an index.html)
//          anything else                               -> 404 with web/404.html
//          /src/*       -> the same ES modules the Node tests use
// API:     GET  /api/health
//          GET  /api/benchmarks        (benchmarks/results.json, if generated)
//          GET  /api/map-config        (which map providers are active; never the key)
//          GET  /api/map-tile/:z/:x/:y.png   (OpenStreetMap tile proxy, LRU cached)
//          POST /api/geocode           { query, country?: 'tr', apiKey? }
//          POST /api/route-matrix      { points: [{ lat, lng }], apiKey?, routes?: [[i, ...]], skipMatrix?,
//                                        trafficProfile?: 'free_flow' | 'morning_rush' | 'midday' | 'evening_rush' | 'night',
//                                        departureTime?: ISO 8601 (future) }
//          POST /api/solve             { qubo: {"i,j": w}, n?, offset?, solver?, options? }
//          POST /api/qaoa              { qubo | graph: { n, edges }, p? }
//          POST /api/cutting-stock     { sheet, kerf, parts, options? }
//          POST /api/cvrp              { depot, customers, vehicles, capacity, distanceMatrix?, durationMatrix?,
//                                        staticDurationMatrix?, trafficSource?, options?: { optimizeBy?,
//                                        trafficProfile?, fuelCostPerKm?, driverCostPerMin?, ... } }
//          POST /api/roster            { demand, employees, shifts?, minRestHours?, options? }
//          POST /api/load-3d           { container, boxes, minSupport?, options? }
//          POST /api/energy            { pv, baseLoad, tariff?, exportPrice, battery, jobs, options? }
//          POST /api/pqc-audit         { domain } (public DNS, pinned TCP/443 only)
//          POST /api/zne               { graph: { n, edges } | qubo, p?, p1?, p2?, readout?, scales? }
//
// The eight compute routes run in a node:worker_threads pool (server/pool.mjs,
// QUBOFORGE_WORKERS, default 2; 0 = inline) with a per-request timeout
// (QUBOFORGE_TASK_TIMEOUT_MS, default 60000). Every API route is rate limited per
// client IP with a sliding one-minute window (429 + Retry-After):
//   API_RATE_LIMIT_PER_MIN (default 60 across all /api/*; 0 disables all limits)
//   compute  RATE_LIMIT_COMPUTE (default 60)   maps  RATE_LIMIT_MAPS (default 30)
//   tiles    RATE_LIMIT_TILES (default 1500)   other RATE_LIMIT_OTHER (default 300)
// Behind a reverse proxy set TRUST_PROXY=1 to rate limit by X-Forwarded-For.

import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as qf from './src/index.mjs';
import { SolverPool } from './server/pool.mjs';
import { createMapServices } from './server/maps.mjs';
import { createPqcAuditor } from './server/pqc_audit.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.join(ROOT, 'web');
const SRC_DIR = path.join(ROOT, 'src');
const RESULTS_FILE = path.join(ROOT, 'benchmarks', 'results.json');
const MAX_BODY = 64 * 1024;
const NOT_FOUND_PAGE = path.join(WEB_DIR, '404.html');

/** Canonical site origin and every public page (used by sitemap tests and the web check). */
export const SITE_ORIGIN = 'https://quboforge.com';
export const SITE_PAGES = [
  '/',
  '/studio/',
  '/docs/',
  '/research/',
  '/kesim-optimizasyonu-qubo/',
  '/lojistik-rota-ve-konteyner-optimizasyonu/',
  '/vardiya-ve-enerji-optimizasyonu/',
  '/openqasm-qaoa-ve-zne/',
];

/** API route -> worker task (all of them are CPU heavy). */
export const COMPUTE_ROUTES = {
  'POST /api/solve': 'solve',
  'POST /api/qaoa': 'qaoa',
  'POST /api/zne': 'zne',
  'POST /api/cutting-stock': 'cutting-stock',
  'POST /api/cvrp': 'cvrp',
  'POST /api/roster': 'roster',
  'POST /api/load-3d': 'load-3d',
  'POST /api/energy': 'energy',
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.cff': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(self)',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

function send(res, status, body, type = 'application/json; charset=utf-8', extra = {}) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...extra });
  res.end(body);
}

const sendJson = (res, status, data, extra = {}) => send(res, status, JSON.stringify(data), 'application/json; charset=utf-8', extra);

async function readBody(req) {
  // Drain oversized input without retaining it or destroying the socket before
  // the 413 response can be delivered (also covers chunked transfer encoding).
  const text = await new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    const cleanup = () => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.off('aborted', onAborted);
    };
    const onError = (err) => { cleanup(); reject(err); };
    const onAborted = () => onError(Object.assign(new Error('request aborted'), { status: 400 }));
    const tooLarge = () => {
      cleanup();
      chunks.length = 0;
      req.resume();
      reject(Object.assign(new Error('Payload Too Large'), { status: 413 }));
    };
    const onData = (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) return tooLarge();
      chunks.push(chunk);
    };
    const onEnd = () => { cleanup(); resolve(Buffer.concat(chunks).toString('utf8')); };
    if (Number(req.headers['content-length']) > MAX_BODY) return tooLarge();
    req.on('data', onData);
    req.once('end', onEnd);
    req.once('error', onError);
    req.once('aborted', onAborted);
  });
  if (!text.trim()) return {};
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    const err = new Error('request body is not valid JSON');
    err.status = 400;
    throw err;
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    const err = new Error('request body must be a JSON object');
    err.status = 400;
    throw err;
  }
  return body;
}

// ------------------------------------------------------------------ rate limit

/** Sliding window of accepted request timestamps per (client, bucket). */
export class RateLimiter {
  constructor(limits = {}, windowMs = 60000, now = Date.now) {
    this.limits = limits;
    this.windowMs = windowMs;
    this.now = now;
    this.hits = new Map();
    this.timer = setInterval(() => this.prune(), Math.max(1000, windowMs));
    this.timer.unref();
  }

  check(client, bucket) {
    const limit = this.limits[bucket];
    if (!(limit > 0)) return { ok: true, limit: 0, remaining: Infinity, retryAfter: 0 };
    const now = this.now();
    const key = `${bucket}|${client}`;
    const hits = (this.hits.get(key) || []).filter((time) => time > now - this.windowMs);
    const ok = hits.length < limit;
    if (ok) hits.push(now);
    this.hits.set(key, hits);
    return { ok, limit, remaining: Math.max(0, limit - hits.length), retryAfter: Math.max(1, Math.ceil((hits[0] + this.windowMs - now) / 1000)) };
  }

  prune() {
    const cutoff = this.now() - this.windowMs;
    for (const [key, hits] of this.hits) if (hits[hits.length - 1] <= cutoff) this.hits.delete(key);
  }

  close() {
    clearInterval(this.timer);
  }
}

const envInt = (name, fallback, env = process.env) => {
  if (env[name] == null || String(env[name]).trim() === '') return fallback;
  const v = Number(env[name]);
  return Number.isFinite(v) && v >= 0 ? Math.floor(v) : fallback;
};

function isAllowedOrigin(origin, req, allowedOrigins) {
  try {
    const parsed = new URL(origin);
    // Browser Origin values have no path, credentials, query or fragment.
    if (origin !== parsed.origin) return false;
    const sameOrigin = `${req.socket.encrypted ? 'https' : 'http'}://${req.headers.host}`;
    return origin === sameOrigin || origin === SITE_ORIGIN || allowedOrigins.has(origin) ||
      (parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname));
  } catch {
    return false;
  }
}

function clientOf(req, trustProxy) {
  if (trustProxy) {
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (fwd) return fwd;
  }
  return req.socket.remoteAddress || 'unknown';
}

function bucketOf(method, pathname) {
  if (pathname === '/api/pqc-audit') return 'pqc';
  if (COMPUTE_ROUTES[`${method} ${pathname}`]) return 'compute';
  if (pathname.startsWith('/api/map-tile/')) return 'tiles';
  if (pathname === '/api/geocode' || pathname === '/api/route-matrix') return 'maps';
  return 'other';
}

// --------------------------------------------------------------------- static

async function isFile(target) {
  try {
    return (await stat(target)).isFile();
  } catch {
    return false;
  }
}

async function sendNotFound(res, html) {
  if (html) {
    try {
      return send(res, 404, await readFile(NOT_FOUND_PAGE), MIME['.html']);
    } catch {
      /* no 404 page on disk: fall back to JSON */
    }
  }
  return sendJson(res, 404, { error: 'not found' });
}

/**
 * Serve a file below baseDir. Folder URLs ending in "/" resolve to their
 * index.html; a folder URL without the trailing slash is redirected (301) so
 * the relative links inside the page keep working.
 */
async function serveStatic(res, baseDir, relative, { site = false, pathname = '' } = {}) {
  const target = path.resolve(baseDir, '.' + path.sep + relative);
  if (target !== baseDir && !target.startsWith(baseDir + path.sep)) return sendJson(res, 403, { error: 'forbidden' });
  let file = target;
  if (site && (relative === '' || relative.endsWith('/'))) file = path.join(target, 'index.html');
  else if (site && !path.extname(target) && (await isFile(path.join(target, 'index.html')))) {
    return send(res, 301, '', 'text/plain; charset=utf-8', { Location: `${pathname}/` });
  }
  if (!(await isFile(file))) return sendNotFound(res, site);
  try {
    const data = await readFile(file);
    const ext = path.extname(file).toLowerCase();
    const cache = ext === '.png' ? { 'Cache-Control': 'public, max-age=86400' } : {};
    return send(res, 200, data, MIME[ext] || 'application/octet-stream', cache);
  } catch {
    return sendNotFound(res, site);
  }
}

// ------------------------------------------------------------------- handlers

const TILE_RE = /^\/api\/map-tile\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})\.png$/;

function makeHandler(ctx) {
  return async function handle(req, res) {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      return sendJson(res, 400, { error: 'bad request' });
    }
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return sendJson(res, 400, { error: 'bad request' });
    }
    if (pathname.includes('\0')) return sendJson(res, 400, { error: 'bad request' });

    if (pathname.startsWith('/api/')) {
      res.setHeader('Vary', 'Origin');
      const origin = req.headers.origin;
      const allowed = origin && isAllowedOrigin(origin, req, ctx.allowedOrigins);
      if (allowed) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Expose-Headers', 'Retry-After, X-RateLimit-Limit, X-RateLimit-Remaining');
      }
      if (origin && !allowed && (req.method === 'POST' || req.method === 'OPTIONS')) {
        return sendJson(res, 403, { error: 'origin_not_allowed' });
      }
      const bucket = bucketOf(req.method, pathname);
      const client = clientOf(req, ctx.trustProxy);
      const apiGate = bucket === 'tiles' ? { ok: true, limit: Infinity, remaining: Infinity } : ctx.apiLimiter.check(client, 'api');
      let gate = apiGate;
      if (apiGate.ok && ctx.apiRateLimit !== 0) {
        const categoryGate = ctx.limiter.check(client, bucket);
        gate = categoryGate.ok ? {
          ...apiGate,
          limit: Math.min(apiGate.limit, categoryGate.limit || Infinity),
          remaining: Math.min(apiGate.remaining, categoryGate.remaining),
        } : categoryGate;
      }
      const rateHeaders = gate.limit ? { 'X-RateLimit-Limit': String(gate.limit), 'X-RateLimit-Remaining': String(gate.remaining) } : {};
      if (!gate.ok) {
        return sendJson(res, 429, { error: 'rate_limit_exceeded', retryAfterSec: gate.retryAfter, ...(!apiGate.ok ? {} : { bucket }) }, { ...rateHeaders, 'Retry-After': String(gate.retryAfter) });
      }
      if (req.method === 'OPTIONS') {
        return send(res, 204, '', 'application/json; charset=utf-8', {
          ...rateHeaders,
          'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
          'Access-Control-Max-Age': '600',
        });
      }
      if (req.method === 'GET' && pathname === '/api/health') {
        return sendJson(
          res,
          200,
          { ok: true, name: 'quboforge', version: qf.VERSION, solvers: qf.SOLVERS, compilers: qf.COMPILERS, site: SITE_ORIGIN, pages: SITE_PAGES, pool: ctx.pool.stats() },
          rateHeaders,
        );
      }
      if (req.method === 'GET' && pathname === '/api/benchmarks') {
        try {
          const text = await readFile(RESULTS_FILE, 'utf8');
          return sendJson(res, 200, { available: true, results: JSON.parse(text) }, rateHeaders);
        } catch {
          return sendJson(res, 200, { available: false, hint: 'run: node benchmarks/run-benchmarks.mjs' }, rateHeaders);
        }
      }
      if (req.method === 'GET' && pathname === '/api/hardware-validation') {
        try {
          const text = await readFile(path.join(ROOT, 'benchmarks/ibm-heron-r2-2026-12-06/quboforge_ibm_heron_r2_results.json'), 'utf8');
          const utilityText = await readFile(path.join(ROOT, 'benchmarks/ibm-heron-r2-2026-12-06/quboforge_utility_scale_zne_results.json'), 'utf8');
          return sendJson(res, 200, { ...JSON.parse(text), utilityScaleAndZne: JSON.parse(utilityText) }, rateHeaders);
        } catch {
          return sendJson(res, 503, { error: 'Hardware evidence file unavailable' }, rateHeaders);
        }
      }
      if (req.method === 'GET' && pathname === '/api/map-config') return sendJson(res, 200, ctx.maps.config(), rateHeaders);
      const tile = TILE_RE.exec(pathname);
      if (tile && (req.method === 'GET' || req.method === 'HEAD')) {
        try {
          const out = await ctx.maps.tile(Number(tile[1]), Number(tile[2]), Number(tile[3]));
          const cache = out.fallback ? 'no-store' : 'public, max-age=86400';
          return send(res, 200, req.method === 'HEAD' ? '' : out.body, 'image/png', { 'Cache-Control': cache, 'X-Tile-Source': out.fallback ? 'fallback' : out.cached ? 'cache' : 'upstream' });
        } catch (err) {
          return sendJson(res, err.status || 400, { error: String(err.message || err) }, rateHeaders);
        }
      }
      if (pathname.startsWith('/api/map-tile/')) return sendJson(res, 400, { error: 'expected /api/map-tile/{z}/{x}/{y}.png' }, rateHeaders);
      const key = `${req.method} ${pathname}`;
      const handlers = {
        'POST /api/pqc-audit': ctx.audit,
        'POST /api/geocode': (body) => ctx.maps.geocode(body),
        'POST /api/route-matrix': (body) => ctx.maps.routeMatrix(body),
      };
      const task = COMPUTE_ROUTES[key];
      if (!task && !handlers[key]) return sendJson(res, 404, { error: 'unknown API route' }, rateHeaders);
      try {
        const body = await readBody(req);
        const result = task ? await ctx.pool.run(task, body) : await handlers[key](body);
        return sendJson(res, 200, result, rateHeaders);
      } catch (err) {
        const status = err.status || 400;
        return sendJson(res, status, { error: String(err.message || err),
          ...(pathname === '/api/pqc-audit' && err.code ? { code: err.code } : {}) }, rateHeaders);
      }
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method not allowed' });
    if (pathname.startsWith('/src/')) return serveStatic(res, SRC_DIR, pathname.slice('/src/'.length));
    return serveStatic(res, WEB_DIR, pathname.slice(1), { site: true, pathname });
  };
}

/**
 * Create the HTTP server.
 *   options.workers     solver threads (default QUBOFORGE_WORKERS or 2; 0 = inline)
 *   options.timeoutMs   per compute request (default QUBOFORGE_TASK_TIMEOUT_MS or 60000)
 *   options.rateLimit   { compute, maps, tiles, pqc, other } requests per minute and client
 *   options.env         API_RATE_LIMIT_PER_MIN (default 60; 0 bypasses all limits),
 *                       ALLOWED_ORIGINS (comma/whitespace-separated exact origins), map settings
 *   options.pqc          TLS auditor dependency overrides (local tests)
 *   options.fetch, options.env, options.nominatimGapMs   map-service injection (tests)
 */
export function createServer(options = {}) {
  const env = options.env ?? process.env;
  const apiRateLimit = envInt('API_RATE_LIMIT_PER_MIN', 60, env);
  const apiLimiter = new RateLimiter({ api: apiRateLimit });
  const pool = new SolverPool({
    size: options.workers ?? envInt('QUBOFORGE_WORKERS', 2),
    timeoutMs: options.timeoutMs ?? envInt('QUBOFORGE_TASK_TIMEOUT_MS', 60000),
    maxQueue: options.maxQueue ?? 64,
  });
  const limiter = new RateLimiter({
    compute: envInt('RATE_LIMIT_COMPUTE', 60),
    maps: envInt('RATE_LIMIT_MAPS', 30),
    tiles: envInt('RATE_LIMIT_TILES', 1500),
    pqc: envInt('RATE_LIMIT_PQC', 12, env),
    other: envInt('RATE_LIMIT_OTHER', 300),
    ...(options.rateLimit || {}),
  });
  const maps = createMapServices({ fetch: options.fetch, env: options.env, nominatimGapMs: options.nominatimGapMs, timeoutMs: options.mapTimeoutMs });
  const allowedOrigins = new Set(String(env.ALLOWED_ORIGINS || '').split(/[,\s]+/).filter(Boolean));
  const audit = createPqcAuditor(options.pqc);
  const ctx = { pool, limiter, apiLimiter, apiRateLimit, allowedOrigins, maps, audit, trustProxy: options.trustProxy ?? process.env.TRUST_PROXY === '1' };
  const handle = makeHandler(ctx);
  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
      else res.end();
      console.error(err);
    });
  });
  server.on('close', () => {
    apiLimiter.close();
    limiter.close();
    pool.close();
  });
  server.quboforge = ctx;
  return server;
}

/** Start listening; resolves with { server, port, url }. Port 0 picks a free port. */
export function start(port = Number(process.env.PORT) || 8820, host = process.env.HOST || '127.0.0.1', options = {}) {
  return new Promise((resolve, reject) => {
    const server = createServer(options);
    server.once('error', reject);
    server.listen(port, host, () => {
      const actual = server.address().port;
      const shown = host === '0.0.0.0' || host === '::' ? 'localhost' : host;
      resolve({ server, port: actual, url: `http://${shown.includes(':') ? `[${shown}]` : shown}:${actual}` });
    });
  });
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  start().then(({ url, server }) => {
    const stats = server.quboforge.pool.stats();
    console.log(`quboforge web lab: ${url} (solver pool: ${stats.inline ? 'inline' : `${stats.size} worker threads`})`);
  });
}

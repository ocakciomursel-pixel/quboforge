// SPDX-License-Identifier: Apache-2.0
// quboforge web lab. All optimisation runs in the browser with the very same
// ES modules that the Node tests and benchmarks import from src/. The page
// loads web/quboforge.bundle.js (built from this file by scripts/build-bundle.mjs),
// a classic script, so it works from http:// and from a double-clicked file://.

import * as qf from '../src/index.mjs';
import { I18N } from './i18n.js';
import { initMarble, bindFileDrop, renderHardware } from './industrial.js';
import { createPqcPanel } from './pqc.js';
import { initFactoryProfile } from './factory-profile.js';

const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const isFile = location.protocol === 'file:';

const state = {
  lang: 'tr',
  theme: 'dark',
  tab: 'cvrp',
  mode: 'dsb',
  preset: 'glass_facade',
  cutMode: 'guillotine',
  parts: [],
  lab: null,
  cut: null,
  cutError: null,
  cvrp: null,
  cvrpDirty: false,
  cvrpPreset: qf.cvrp.INDUSTRIAL_ROUTING_DEFAULTS.preset,
  cvrpLayer: 'forge',
  cvrpObjective: qf.cvrp.INDUSTRIAL_ROUTING_DEFAULTS.optimizeBy,
  cvrpTraffic: qf.cvrp.INDUSTRIAL_ROUTING_DEFAULTS.trafficProfile,
  workspace: 'business',
  opening: true,
  cvrpFit: true,
  fleet: null,
  addr: null,
  mapConfig: null,
  // v0.4.0 real-road pipeline: phase 'idle' | 'loading' | 'done' | 'failed'
  road: { phase: 'idle' },
  gkey: '',
  gkeyMsg: null,
  basemap: 'light',
  addStops: false,
  ind: 'roster',
  roster: null,
  load: null,
  energy: null,
  zne: null,
  errors: {},
  industryRan: false,
  bench: null,
  benchRequested: false,
};

// ------------------------------------------------------------------ helpers

function t(key, vars) {
  let text = I18N[state.lang][key] ?? I18N.tr[key] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) text = text.replaceAll(`{${k}}`, String(v));
  return text;
}

const locale = () => (state.lang === 'tr' ? 'tr-TR' : 'en-US');
const nf = (value, digits = 0) =>
  new Intl.NumberFormat(locale(), { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const cssVar = (name) => getComputedStyle(root).getPropertyValue(name).trim();
const clampInt = (value, lo, hi, fallback) => {
  const v = Math.floor(Number(value));
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
};
const num = (value, fallback = 0) => {
  const v = Number(value);
  return Number.isFinite(v) ? v : fallback;
};
const r2 = (v) => Math.round(v * 100) / 100;

function metric(label, value, sub = '', cls = '') {
  if (state.workspace === 'business' && /QUBO|dSB|qubit|spin/i.test(label + ' ' + sub)) return '';
  return `<div class="metric ${cls}"><span>${esc(label)}</span><b>${esc(value)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</div>`;
}

function store(key, value) {
  try {
    localStorage.setItem(`quboforge.${key}`, value);
  } catch {
    /* storage unavailable: preference simply does not persist */
  }
}

function recall(key) {
  try {
    return localStorage.getItem(`quboforge.${key}`);
  } catch {
    return null;
  }
}

/**
 * Run a synchronous computation after the busy state has painted. `after` runs once
 * the button is enabled again (the real-road request starts from there).
 */
function withBusy(button, fn, after) {
  const label = button.querySelector('span');
  button.disabled = true;
  label.textContent = t('running');
  document.body.dataset.busy = '1';
  setTimeout(() => {
    try {
      fn();
    } finally {
      button.disabled = false;
      label.textContent = t(label.dataset.i18n);
      delete document.body.dataset.busy;
    }
    if (after) after();
  }, 30);
}

function showError(key, message) {
  state.errors[key] = message || null;
  const box = $(`${key}Error`);
  if (!box) return;
  box.hidden = !message;
  box.textContent = message ? t('errGeneric', { msg: message }) : '';
}

/** Async variant of withBusy: errors end up in the `${errKey}Error` box. */
function withBusyAsync(button, fn, errKey) {
  const label = button.querySelector('span');
  button.disabled = true;
  label.textContent = t('running');
  document.body.dataset.busy = '1';
  setTimeout(async () => {
    try {
      await fn();
    } catch (err) {
      showError(errKey, String((err && err.message) || err));
    } finally {
      button.disabled = false;
      label.textContent = t(label.dataset.i18n);
      delete document.body.dataset.busy;
    }
  }, 30);
}

/** Save text as a file (Blob + temporary link); works under http:// and file://. */
function downloadText(name, text, type = 'text/plain;charset=utf-8') {
  const blob = new Blob([text], { type });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/** POST JSON to the same-origin API; throws with the server's error text. */
async function postJson(url, body) {
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) });
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) throw Object.assign(new Error((data && data.error) || `HTTP ${response.status}`), { status: response.status, code: data?.code });
  return data;
}

const pqc = createPqcPanel({ $, t, nf, esc, metric, withBusy, withBusyAsync, postJson, downloadText, isFile });

const fileStamp = () => new Date().toISOString().slice(0, 10);
const slugify = (s) => qf.cvrp.foldTr(s).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'plan';

// --------------------------------------------------------------- i18n/theme

function applyI18n() {
  root.lang = state.lang;
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of document.querySelectorAll('[data-i18n-title]')) el.title = t(el.dataset.i18nTitle);
  for (const el of document.querySelectorAll('[data-i18n-aria]')) el.setAttribute('aria-label', t(el.dataset.i18nAria));
  for (const el of document.querySelectorAll('[data-i18n-placeholder]')) el.placeholder = t(el.dataset.i18nPlaceholder);
  for (const el of document.querySelectorAll('[data-num]')) el.textContent = nf(Number(el.dataset.num));
  for (const btn of document.querySelectorAll('[data-lang]')) btn.setAttribute('aria-pressed', String(btn.dataset.lang === state.lang));
  $('themeToggle').setAttribute('aria-label', t('themeLabel'));
  $('labHint').textContent = t(state.mode === 'qaoa' ? 'labHintQaoa' : 'labHintSb');
  for (const key of Object.keys(state.errors)) showError(key, state.errors[key]);
  renderParts();
  renderStops();
  renderAddrResults();
  renderProvider();
  renderRoadBar();
  renderLoadBoxes();
  renderLab(false);
  renderCut();
  renderCvrp();
  renderRoster();
  renderLoad();
  renderEnergy();
  renderZne();
  pqc.render();
  renderBench();
}

function setTheme(theme) {
  state.theme = theme;
  root.dataset.theme = theme;
  store('theme', theme);
  drawLab(1);
  if (fleetMap && state.tab === 'cvrp') fleetMap.draw();
}

// --------------------------------------------------------------------- tabs

const tabs = [...document.querySelectorAll('.tab')];

function selectTab(name, focus = false) {
  if (!tabs.some((tab) => tab.dataset.tab === name)) name = 'cvrp';
  const workspace = ['lab', 'noise', 'pqc', 'hardware', 'grant'].includes(name) ? 'research' : 'business';
  setWorkspace(workspace);
  state.tab = name;
  for (const tab of tabs) {
    const on = tab.dataset.tab === name;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    $(`p-${tab.dataset.tab}`).hidden = !on;
    if (on && focus) tab.focus();
  }
  try {
    history.replaceState(null, '', `#${name}`);
  } catch {
    /* ignore */
  }
  if (name === 'lab') drawLab(1);
  if (name === 'cut' && !state.cut && !state.cutError) runCut();
  if (name === 'cvrp') {
    if (!state.cvrp) {
      // quick first view, then the real road network (server mode, real-map recipes)
      runCvrp();
      if (!state.opening) {
        if (roadsWanted()) realRoads(false);
      }
      if (state.opening) { state.road = { phase: 'snapshot', provider: state.fleet?.road?.provider || 'estimate' }; renderRoadBar(); }
      state.opening = false;
    } else if (fleetMap) fleetMap.draw();
  }
  if (name === 'industry' && !state.industryRan) {
    state.industryRan = true;
    runRoster();
    runLoad();
    runEnergy();
  }
  if (name === 'noise' && !state.zne && !state.errors.zne) runZne();
  if (name === 'pqc') pqc.open();
  if (name === 'hardware') renderHardware();
  if (name === 'grant' && !state.benchRequested) loadBench();
}

function setWorkspace(workspace) {
  state.workspace = workspace;
  document.body.dataset.workspace = workspace;
  for (const button of document.querySelectorAll('[data-workspace-mode]')) button.setAttribute('aria-pressed', String(button.dataset.workspaceMode === workspace));
  for (const tab of tabs) tab.hidden = ['lab', 'noise', 'pqc', 'hardware', 'grant'].includes(tab.dataset.tab) !== (workspace === 'research');
}

function setIndustryView(view) {
  state.ind = view;
  for (const btn of document.querySelectorAll('[data-ind]')) btn.setAttribute('aria-pressed', String(btn.dataset.ind === view));
  for (const id of ['roster', 'load', 'energy']) $(`ind-${id}`).hidden = id !== view;
}

// ------------------------------------------------------------ canvas basics

function frame(canvas, pad) {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return null;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.font = `11px ${cssVar('--mono')}`;
  ctx.textBaseline = 'middle';
  return { ctx, w, h, x0: pad.l, y0: pad.t, pw: w - pad.l - pad.r, ph: h - pad.t - pad.b };
}

function hline(f, y, color, dash = []) {
  const { ctx } = f;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.setLineDash(dash);
  ctx.beginPath();
  ctx.moveTo(f.x0, Math.round(y) + 0.5);
  ctx.lineTo(f.x0 + f.pw, Math.round(y) + 0.5);
  ctx.stroke();
  ctx.restore();
}

function label(f, text, x, y, align = 'left') {
  f.ctx.fillStyle = cssVar('--muted');
  f.ctx.textAlign = align;
  f.ctx.fillText(text, x, y);
}

// ---------------------------------------------------------------------- lab

let labAnimation = 0;

function runLab() {
  const mode = state.mode;
  const n = clampInt($('labN').value, 8, mode === 'qaoa' ? 12 : 64, 24);
  const seed = clampInt($('labSeed').value, 1, 999999, 7);
  const schedule = $('labSchedule').value;
  const p = clampInt($('labDepth').value, 1, 3, 1);
  const graph = qf.randomRegularGraph(n, 3, seed);
  const ising = qf.maxCutToIsing(graph);
  const sb = qf.simulatedBifurcation(ising, {
    mode: mode === 'bsb' ? 'bsb' : 'dsb',
    steps: 600,
    nTrajectories: 32,
    schedule,
    seed,
    historyPoints: 200,
    traceSpins: 64,
  });
  const optimum = n <= 20 ? qf.bruteForce(ising).energy : null;
  let qaoa = null;
  let table = null;
  let qasm;
  if (mode === 'qaoa') {
    table = qf.energyTable(ising);
    qaoa = qf.optimizeQaoa(ising, { p, seed, tableInfo: table });
    qasm = qaoa.qasm;
  } else {
    qasm = qf.qaoaQasm3(ising, { p: 1 });
  }
  state.lab = { mode, n, seed, p, graph, sb, optimum, qaoa, table, qasm, check: qf.validateQasm3(qasm) };
  renderLab(true);
}

function renderLab(animate) {
  const L = state.lab;
  if (!L) return;
  const { sb, graph } = L;
  const H = sb.history;
  const cut = -sb.energy;
  const opt = L.optimum === null ? null : -L.optimum;
  let html = '';
  if (L.mode === 'qaoa') {
    const q = L.qaoa;
    const ratio = q.groundEnergy !== 0 ? q.expectation / q.groundEnergy : 1;
    html += metric(t('mExpCut'), nf(-q.expectation, 3), `p = ${q.p}`, 'good');
    html += metric(t('mRatio'), nf(ratio, 4));
    html += metric(t('mPopt'), `${nf(100 * q.pOptimal, 2)} %`);
    html += metric(t('mSample'), nf(-q.bestSample.energy));
    html += metric(t('mOpt'), nf(-q.groundEnergy), t('mOptSub'));
    html += metric(t('mDsbCut'), nf(cut), '', 'warn');
    html += metric(t('mQaoaTime'), `${nf(q.elapsedMs, 1)} ms`);
    html += metric(t('mDsbTime'), `${nf(sb.elapsedMs, 1)} ms`);
    $('labChart1Title').textContent = t('chartSpectrum');
    $('labChart2Title').textContent = t('chartDepth');
    $('labLegend1').innerHTML =
      `<span class="k-accent"><i></i><span>${esc(t('legQaoa'))}</span></span>` +
      `<span class="k-muted"><i></i><span>${esc(t('legUniform'))}</span></span>` +
      `<span class="k-amber"><i></i><span>${esc(t('legOpt'))}</span></span>`;
    $('labLegend2').innerHTML =
      `<span class="k-accent"><i></i><span>${esc(t('legExpect'))}</span></span>` +
      `<span class="k-amber"><i></i><span>${esc(t('legDsb'))}</span></span>` +
      `<span class="k-muted"><i></i><span>${esc(t('legOpt'))}</span></span>`;
  } else {
    html += metric(t('mCut'), nf(cut), `${graph.edges.length} ${t('edges')}`, 'good');
    html += metric(t('mOpt'), opt === null ? '-' : nf(opt), t(opt === null ? 'mOptNa' : 'mOptSub'));
    html += metric(t('mGap'), opt === null || opt === 0 ? '-' : `${nf((100 * (opt - cut)) / opt, 2)} %`);
    html += metric(t('mTime'), `${nf(sb.elapsedMs, 1)} ms`);
    html += metric(t('mWall'), `${nf(100 * H.bifurcated[H.points - 1], 0)} %`);
    html += metric(t('mC0'), sb.params.c0.toFixed(4));
    $('labChart1Title').textContent = t('chartTraj');
    $('labChart2Title').textContent = t('chartEnergy');
    $('labLegend1').innerHTML =
      `<span class="k-accent"><i></i><span>${esc(t('legUp'))}</span></span>` +
      `<span class="k-amber"><i></i><span>${esc(t('legDown'))}</span></span>`;
    $('labLegend2').innerHTML =
      `<span class="k-accent"><i></i><span>${esc(t('legBest'))}</span></span>` +
      `<span class="k-muted"><i></i><span>${esc(t('legMean'))}</span></span>` +
      `<span class="k-amber"><i></i><span>${esc(t('legPump'))}</span></span>`;
  }
  $('labMetrics').innerHTML = html;
  $('qasmCode').textContent = L.qasm;
  const stats = L.check.stats;
  $('qasmStats').textContent =
    t('qasmStats', { q: stats.qubits, g: nf(stats.gates), d: nf(stats.depth) }) +
    (L.mode === 'qaoa' ? '' : ` | ${t('qasmParam')}`);

  cancelAnimationFrame(labAnimation);
  if (!animate || reducedMotion || L.mode === 'qaoa') {
    drawLab(1);
    return;
  }
  const start = performance.now();
  const tick = (time) => {
    const progress = Math.min(1, (time - start) / 1400);
    drawLab(progress);
    if (progress < 1) labAnimation = requestAnimationFrame(tick);
  };
  labAnimation = requestAnimationFrame(tick);
}

function drawLab(progress) {
  const L = state.lab;
  if (!L || state.tab !== 'lab') return;
  if (L.mode === 'qaoa') {
    drawSpectrum(L);
    drawDepth(L);
  } else {
    drawTrajectories(L, progress);
    drawEnergy(L, progress);
  }
}

function drawTrajectories(L, progress) {
  const H = L.sb.history;
  const f = frame($('labTraj'), { l: 34, r: 12, t: 14, b: 26 });
  if (!f) return;
  const { ctx } = f;
  const m = H.points;
  const upto = Math.max(1, Math.round(progress * m));
  const yOf = (v) => f.y0 + ((1 - v) / 2) * f.ph;
  const line = cssVar('--line');
  for (const v of [1, 0, -1]) {
    hline(f, yOf(v), v === 0 ? cssVar('--line-strong') : line, v === 0 ? [4, 4] : []);
    label(f, v > 0 ? '+1' : v < 0 ? '-1' : '0', f.x0 - 6, yOf(v), 'right');
  }
  const up = cssVar('--accent');
  const down = cssVar('--amber');
  const last = H.x[m - 1];
  ctx.lineWidth = 1.1;
  ctx.globalAlpha = 0.8;
  for (let i = 0; i < H.traceSpins; i++) {
    ctx.strokeStyle = last[i] >= 0 ? up : down;
    ctx.beginPath();
    ctx.moveTo(f.x0, yOf(0));
    for (let k = 0; k < upto; k++) ctx.lineTo(f.x0 + ((k + 1) / m) * f.pw, yOf(H.x[k][i]));
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  label(f, 't = 0', f.x0, f.h - 10, 'left');
  label(f, `t = ${nf(H.t[m - 1], 0)}`, f.x0 + f.pw, f.h - 10, 'right');
}

function drawEnergy(L, progress) {
  const H = L.sb.history;
  const f = frame($('labEnergy'), { l: 46, r: 12, t: 14, b: 26 });
  if (!f) return;
  const { ctx } = f;
  const m = H.points;
  const upto = Math.max(1, Math.round(progress * m));
  let lo = Infinity;
  let hi = -Infinity;
  for (let k = 0; k < m; k++) {
    lo = Math.min(lo, H.bestEnergy[k]);
    hi = Math.max(hi, H.meanEnergy[k]);
  }
  lo = Math.min(lo, L.sb.energy, L.optimum ?? Infinity);
  if (!(hi > lo)) hi = lo + 1;
  const span = hi - lo;
  const yOf = (e) => f.y0 + (1 - (e - lo) / span) * f.ph;
  const xOf = (k) => f.x0 + ((k + 1) / m) * f.pw;
  hline(f, yOf(lo), cssVar('--line'));
  hline(f, yOf(hi), cssVar('--line'));
  label(f, nf(hi, 1), f.x0 - 6, yOf(hi), 'right');
  label(f, nf(lo, 1), f.x0 - 6, yOf(lo), 'right');
  const a0 = L.sb.params.a0 || 1;
  const series = [
    { data: (k) => f.y0 + (1 - H.pump[k] / a0) * f.ph, color: cssVar('--amber'), dash: [3, 4], width: 1 },
    { data: (k) => yOf(H.meanEnergy[k]), color: cssVar('--muted'), dash: [], width: 1.2 },
    { data: (k) => yOf(H.bestEnergy[k]), color: cssVar('--accent'), dash: [], width: 1.8 },
  ];
  for (const s of series) {
    ctx.save();
    ctx.strokeStyle = s.color;
    ctx.lineWidth = s.width;
    ctx.setLineDash(s.dash);
    ctx.beginPath();
    for (let k = 0; k < upto; k++) {
      if (k === 0) ctx.moveTo(xOf(k), s.data(k));
      else ctx.lineTo(xOf(k), s.data(k));
    }
    ctx.stroke();
    ctx.restore();
  }
  label(f, 't = 0', f.x0, f.h - 10, 'left');
  label(f, `E = ${nf(L.sb.energy, 1)}`, f.x0 + f.pw, f.h - 10, 'right');
}

function drawSpectrum(L) {
  const f = frame($('labTraj'), { l: 46, r: 12, t: 14, b: 26 });
  if (!f) return;
  const { ctx } = f;
  const probs = L.qaoa.probs;
  const energies = L.table.table;
  const dim = probs.length;
  const order = Array.from({ length: dim }, (_, z) => z).sort((a, b) => energies[a] - energies[b]);
  const bins = Math.max(8, Math.min(dim, Math.floor(f.pw / 3)));
  const mass = new Float64Array(bins);
  const count = new Float64Array(bins);
  let optimalStates = 0;
  const tol = 1e-9 * Math.max(1, Math.abs(L.table.min));
  for (let r = 0; r < dim; r++) {
    const b = Math.min(bins - 1, Math.floor((r * bins) / dim));
    mass[b] += probs[order[r]];
    count[b] += 1 / dim;
    if (energies[order[r]] <= L.table.min + tol) optimalStates++;
  }
  let top = 0;
  for (let b = 0; b < bins; b++) top = Math.max(top, mass[b], count[b]);
  const bw = f.pw / bins;
  const base = f.y0 + f.ph;
  hline(f, base, cssVar('--line-strong'));
  label(f, nf(top, 3), f.x0 - 6, f.y0, 'right');
  label(f, '0', f.x0 - 6, base, 'right');
  ctx.fillStyle = cssVar('--accent');
  for (let b = 0; b < bins; b++) {
    const hgt = (mass[b] / top) * f.ph;
    ctx.fillRect(f.x0 + b * bw, base - hgt, Math.max(1, bw - 1), hgt);
  }
  ctx.strokeStyle = cssVar('--muted');
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  for (let b = 0; b < bins; b++) {
    const y = base - (count[b] / top) * f.ph;
    if (b === 0) ctx.moveTo(f.x0, y);
    ctx.lineTo(f.x0 + b * bw, y);
    ctx.lineTo(f.x0 + (b + 1) * bw, y);
  }
  ctx.stroke();
  ctx.fillStyle = cssVar('--amber');
  ctx.fillRect(f.x0, base + 3, Math.max(3, (optimalStates / dim) * f.pw), 3);
  label(f, `E = ${nf(L.table.min, 1)}`, f.x0, f.h - 8, 'left');
  label(f, `E = ${nf(L.table.max, 1)}`, f.x0 + f.pw, f.h - 8, 'right');
}

function drawDepth(L) {
  const f = frame($('labEnergy'), { l: 46, r: 16, t: 16, b: 26 });
  if (!f) return;
  const { ctx } = f;
  const trace = L.qaoa.trace;
  const ground = L.qaoa.groundEnergy;
  const dsb = L.sb.energy;
  let hi = dsb;
  for (const point of trace) hi = Math.max(hi, point.expectation);
  let lo = Math.min(ground, dsb);
  const padE = (hi - lo || 1) * 0.12;
  hi += padE;
  lo -= padE;
  const yOf = (e) => f.y0 + (1 - (e - lo) / (hi - lo)) * f.ph;
  const xOf = (k) => (trace.length === 1 ? f.x0 + f.pw / 2 : f.x0 + 24 + (k / (trace.length - 1)) * (f.pw - 48));
  hline(f, yOf(ground), cssVar('--muted'), [4, 4]);
  hline(f, yOf(dsb) - 1, cssVar('--amber'));
  label(f, nf(ground, 1), f.x0 - 6, yOf(ground), 'right');
  ctx.strokeStyle = cssVar('--accent');
  ctx.fillStyle = cssVar('--accent');
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  trace.forEach((point, k) => {
    if (k === 0) ctx.moveTo(xOf(k), yOf(point.expectation));
    else ctx.lineTo(xOf(k), yOf(point.expectation));
  });
  ctx.stroke();
  trace.forEach((point, k) => {
    ctx.beginPath();
    ctx.arc(xOf(k), yOf(point.expectation), 4, 0, 2 * Math.PI);
    ctx.fill();
    label(f, `p = ${point.p}`, xOf(k), f.h - 10, 'center');
    label(f, nf(point.expectation, 2), xOf(k), yOf(point.expectation) - 12, 'center');
  });
}

function setMode(mode) {
  state.mode = mode;
  for (const btn of document.querySelectorAll('[data-mode]')) btn.setAttribute('aria-pressed', String(btn.dataset.mode === mode));
  const slider = $('labN');
  slider.max = mode === 'qaoa' ? '12' : '64';
  if (mode === 'qaoa' && Number(slider.value) > 12) slider.value = '12';
  $('labNOut').textContent = slider.value;
  $('labDepthField').hidden = mode !== 'qaoa';
  $('labSchedule').closest('.field').hidden = mode === 'qaoa';
  $('labHint').textContent = t(mode === 'qaoa' ? 'labHintQaoa' : 'labHintSb');
}

// ------------------------------------------------------------ cutting stock

const partLabel = (p) => (state.lang === 'en' && p.labelEn ? p.labelEn : p.label);

function setCutMode(mode) {
  state.cutMode = mode === 'guillotine' ? 'guillotine' : 'free';
  for (const btn of document.querySelectorAll('[data-cutmode]')) btn.setAttribute('aria-pressed', String(btn.dataset.cutmode === state.cutMode));
}

function loadPreset(key) {
  const preset = qf.cuttingStock.CUTTING_PRESETS[key];
  state.preset = key;
  state.parts = preset.parts.map((p) => ({ ...p }));
  $('cutW').value = preset.sheet.w;
  $('cutH').value = preset.sheet.h;
  $('cutKerf').value = preset.kerf;
  $('cutPrice').value = preset.sheetPrice;
  setCutMode(preset.cutMode);
  for (const btn of document.querySelectorAll('[data-preset]')) btn.setAttribute('aria-pressed', String(btn.dataset.preset === key));
  renderParts();
}

function partsCountText() {
  const total = state.parts.reduce((a, p) => a + Math.max(0, Math.floor(num(p.qty))), 0);
  return t('partsCount', { n: nf(total), k: state.parts.length });
}

/** Order parts as two-row cards so four-digit sizes are never clipped in the narrow side panel. */
function renderParts() {
  const cards = state.parts
    .map(
      (p, i) => `<div class="part-card" data-row="${i}">
        <div class="part-top">
          <span class="part-id">${esc(p.id)}</span>
          <input type="text" data-f="label" value="${esc(partLabel(p))}" aria-label="${esc(t('colPart'))} ${esc(p.id)}">
          <button type="button" class="row-del" data-del="${i}" aria-label="${esc(t('removePart'))} ${esc(p.id)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button>
        </div>
        <div class="part-dims">
          <label><span>${esc(t('colW'))}</span><input type="number" data-f="w" min="1" step="1" value="${esc(p.w)}" inputmode="numeric" aria-label="${esc(t('colW'))} ${esc(p.id)}"></label>
          <label><span>${esc(t('colH'))}</span><input type="number" data-f="h" min="1" step="1" value="${esc(p.h)}" inputmode="numeric" aria-label="${esc(t('colH'))} ${esc(p.id)}"></label>
          <label><span>${esc(t('colQty'))}</span><input type="number" data-f="qty" min="0" step="1" value="${esc(p.qty)}" inputmode="numeric" aria-label="${esc(t('colQty'))} ${esc(p.id)}"></label>
          <label class="part-rot" title="${esc(t('colRotTitle'))}"><input type="checkbox" data-f="rotate" ${p.rotate ? 'checked' : ''} aria-label="${esc(t('colRotTitle'))} ${esc(p.id)}"><span>${esc(t('colRot'))}</span></label>
        </div>
      </div>`,
    )
    .join('');
  $('cutParts').innerHTML = cards;
  $('cutCount').textContent = partsCountText();
}

function nextPartId() {
  const used = new Set(state.parts.map((p) => p.id));
  for (let k = 1; k < 1000; k++) {
    const id = `N${k}`;
    if (!used.has(id)) return id;
  }
  return `N${Date.now()}`;
}

function runCut() {
  const input = {
    sheet: { w: num($('cutW').value), h: num($('cutH').value) },
    kerf: num($('cutKerf').value),
    cutMode: state.cutMode,
    parts: state.parts.map((p) => ({ id: p.id, label: p.label, w: num(p.w), h: num(p.h), qty: Math.floor(num(p.qty)), rotate: Boolean(p.rotate) })),
  };
  state.cut = null;
  state.cutError = null;
  try {
    const total = input.parts.reduce((a, p) => a + Math.max(0, p.qty), 0);
    if (total > 400) throw new Error(state.lang === 'tr' ? 'tarayıcı demosu en fazla 400 parça çözer' : 'the browser demo is limited to 400 parts');
    const result = qf.cuttingStock.solveCuttingStock(input, {
      solver: 'dsb',
      seed: 1,
      randomRuns: 24,
      maxPatterns: 100,
      sb: { steps: 400, nTrajectories: 32 },
    });
    state.cut = { result, parts: state.parts.map((p) => ({ ...p })) };
  } catch (err) {
    state.cutError = String(err.message || err);
  }
  renderCut();
}

function sheetSvg(sheet, size, index) {
  const fs = Math.round(size.h * 0.075);
  let out = `<figure class="sheet"><svg viewBox="0 0 ${size.w} ${size.h}" role="img" aria-label="${esc(t('sheetsUnit'))} ${index + 1}">`;
  out += `<rect class="sheet-bg" x="0" y="0" width="${size.w}" height="${size.h}" stroke-width="${size.w / 220}" />`;
  for (const pl of sheet.placements) {
    out += `<rect class="part t${pl.type % 10}" x="${pl.x}" y="${pl.y}" width="${pl.w}" height="${pl.h}" stroke-width="${size.w / 320}" />`;
    if (pl.w > fs * 1.7 && pl.h > fs * 1.15) {
      out += `<text x="${pl.x + pl.w / 2}" y="${pl.y + pl.h / 2}" font-size="${fs}" text-anchor="middle" dominant-baseline="central">${esc(pl.id)}</text>`;
    }
  }
  out += `</svg><figcaption><span>#${index + 1}</span><span>${esc(t('waste'))} ${nf(sheet.wastePct, 1)} %</span></figcaption></figure>`;
  return out;
}

function renderCut() {
  const errorBox = $('cutError');
  errorBox.hidden = !state.cutError;
  errorBox.textContent = state.cutError ? t('errGeneric', { msg: state.cutError }) : '';
  for (const id of ['cutDxf', 'cutSheet', 'cutJson']) $(id).disabled = !state.cut;
  if (!state.cut) {
    const empty = `<p class="empty">${esc(t('cutEmpty'))}</p>`;
    $('cutMetrics').innerHTML = '';
    $('cutBase').innerHTML = empty;
    $('cutOpt').innerHTML = empty;
    $('cutBaseSum').textContent = '';
    $('cutOptSum').textContent = '';
    $('cutLegend').innerHTML = '';
    $('cutNote').textContent = '';
    $('cutFamilies').innerHTML = '';
    return;
  }
  const { result, parts } = state.cut;
  const { baseline, optimized, problem } = result;
  const money = qf.cuttingStock.cuttingSavings(result, {
    sheetPrice: num($('cutPrice').value),
    jobsPerMonth: Math.max(1, num($('cutJobs').value, 1)),
    usdTry: Math.max(0.0001, num($('cutFx').value, 1)),
  });
  const saved = money.sheetsSavedPerJob;
  let html = '';
  html += metric(t('mSheetsClassic'), nf(baseline.sheetCount), `${t('waste')} ${nf(baseline.wastePct, 1)} %`, 'warn');
  html += metric(t('mSheetsForge'), nf(optimized.sheetCount), `${t('waste')} ${nf(optimized.wastePct, 1)} %`, 'good');
  html += metric(t('mSheetsSaved'), nf(saved), t('perJob'), saved > 0 ? 'good' : '');
  html += metric(t('mLower'), `${nf(problem.lowerBoundSheets)} ${t('sheetsUnit')}`);
  html += metric(t('mMonthlyTry'), `${nf(money.monthlyTry)} TL`, `${nf(money.sheetsSavedPerMonth)} ${t('sheetsUnit')}`, saved > 0 ? 'good' : '');
  html += metric(t('mMonthlyUsd'), `${nf(money.monthlyUsd)} USD`);
  html += metric(t('mTime'), `${nf(result.timing.totalMs)} ms`, `dSB ${nf(result.qubo.solverMs)} ms`);
  html += metric(t('mCutMode'), t(problem.cutMode === 'guillotine' ? 'cutModeGuillotine' : 'cutModeFree'));
  $('cutMetrics').innerHTML = html;
  $('cutBase').innerHTML = baseline.sheets.map((s, i) => sheetSvg(s, problem.sheet, i)).join('');
  $('cutOpt').innerHTML = optimized.sheets.map((s, i) => sheetSvg(s, problem.sheet, i)).join('');
  $('cutBaseSum').textContent = `${nf(baseline.sheetCount)} ${t('sheetsUnit')} | ${nf(baseline.wastePct, 1)} %`;
  $('cutOptSum').textContent = `${nf(optimized.sheetCount)} ${t('sheetsUnit')} | ${nf(optimized.wastePct, 1)} %`;
  $('cutLegend').innerHTML = parts
    .filter((p) => Math.floor(num(p.qty)) > 0)
    .map((p, i) => `<span><i class="b${i % 10}"></i>${esc(p.id)} ${esc(partLabel(p))} <span class="num">${esc(p.w)} x ${esc(p.h)}, ${esc(p.qty)}</span></span>`)
    .join('');
  const famRows = ['shelf', 'guillotine', 'staged', 'maxrects', 'repack']
    .filter((f) => result.families[f])
    .map((f) => `<tr><td>${esc(t(`fam_${f}`))}</td><td class="num r">${nf(result.families[f].sheetCount)}</td><td class="num r">${nf(result.families[f].wastePct, 2)}</td><td class="num">${esc(result.families[f].method)}</td></tr>`)
    .join('');
  $('cutFamilies').innerHTML = `<caption>${esc(t('famTitle'))}</caption><thead><tr><th>${esc(t('colMethod'))}</th><th class="r">${esc(t('colSheets'))}</th><th class="r">${esc(t('colWaste'))}</th><th>${esc(t('colRun'))}</th></tr></thead><tbody>${famRows}</tbody>`;
  const v = result.validation.optimized;
  const check = { o: v.overlaps, b: v.outOfBounds, m: v.missing, x: v.extra, g: v.nonGuillotine };
  $('cutNote').textContent =
    optimized.source === 'qubo'
      ? t('cutNoteQubo', {
          v: result.qubo.variables,
          s: result.qubo.selected,
          e: t(result.qubo.exactCover ? 'yes' : 'no'),
          r: result.qubo.repairedParts,
          ...check,
        })
      : t('cutNoteHeur', { q: result.quboPlan.sheetCount, h: result.bestHeuristic.sheetCount, ...check });
}

// -------------------------------------------------- cutting: import / export

function setCutMessage(text, isError = false) {
  const box = $('cutCsvMsg');
  box.textContent = text;
  box.classList.toggle('error', isError);
}

function importParts(text) {
  const parsed = qf.dataImport.parsePartsText(text);
  const lines = parsed.errors.slice(0, 3).map((e) => t('importLine', { l: e.line, m: e.message }));
  if (!parsed.parts.length) {
    setCutMessage([t('importEmpty'), ...lines].join(' '), true);
    return;
  }
  state.parts = parsed.parts.map((p) => ({ ...p, labelEn: p.label }));
  state.preset = 'custom';
  for (const btn of document.querySelectorAll('[data-preset]')) btn.setAttribute('aria-pressed', 'false');
  renderParts();
  setCutMessage([t('importPartsMsg', { n: parsed.parts.length, e: parsed.errors.length }), ...lines].join(' '));
  withBusy($('cutRun'), runCut);
}

function cutSampleCsv() {
  return '﻿' + qf.dataImport.partsToCsv(state.parts, { lang: state.lang });
}

function downloadCutDxf() {
  if (!state.cut) return;
  const { result } = state.cut;
  const dxf = qf.dxf.planToDxf({ sheet: result.problem.sheet, sheets: result.optimized.sheets }, { title: `${state.preset} ${result.optimized.method}` });
  downloadText(`quboforge-${slugify(state.preset)}-${result.optimized.sheetCount}-plaka-${fileStamp()}.dxf`, dxf, 'application/dxf');
}

function downloadCutJson() {
  if (!state.cut) return;
  const { result, parts } = state.cut;
  const doc = {
    generator: `quboforge ${qf.VERSION}`,
    generatedAt: new Date().toISOString(),
    preset: state.preset,
    problem: result.problem,
    parts: parts.map((p) => ({ id: p.id, label: p.label, w: num(p.w), h: num(p.h), qty: Math.floor(num(p.qty)), rotate: Boolean(p.rotate) })),
    baseline: { method: result.baseline.method, sheetCount: result.baseline.sheetCount, wastePct: result.baseline.wastePct },
    optimized: result.optimized,
    validation: result.validation.optimized,
  };
  downloadText(`quboforge-${slugify(state.preset)}-plan-${fileStamp()}.json`, JSON.stringify(doc, null, 2), 'application/json');
}

const PRINT_COLOURS = ['#58b392', '#dba653', '#7aa8d8', '#cf8499', '#a59fdd', '#84bdbe', '#c0ba66', '#d98f66', '#98b377', '#b397c6'];

const PRINT_STYLE = `body{font:13px/1.45 "Segoe UI",Arial,sans-serif;color:#17201b;margin:24px;font-variant-numeric:tabular-nums}
h1{font-size:20px;margin:0 0 4px}h2{font-size:15px;margin:18px 0 6px}p{margin:4px 0}
table{border-collapse:collapse;width:100%;margin:6px 0 14px}th,td{border:1px solid #b4ae9c;padding:4px 6px;text-align:left}
th{background:#efede4}td.r,th.r{text-align:right}.num{font-family:Consolas,"Cascadia Mono",monospace}
.sheet{page-break-inside:avoid;margin-bottom:18px}.sheet svg{width:100%;max-width:900px;height:auto;border:1px solid #b4ae9c}
.muted{color:#56615a}.sign{margin-top:28px;border-top:1px solid #17201b;width:260px;padding-top:4px}
@media print{body{margin:10mm}a{color:#17201b}}`;

/** A self-contained, print-ready HTML document (no scripts, inline styles only). */
function printDocument(title, body) {
  return `<!doctype html>\n<html lang="${state.lang}">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${esc(title)}</title>\n<style>${PRINT_STYLE}</style>\n</head>\n<body>\n${body}\n<p class="muted">${esc(t('generatedBy', { v: qf.VERSION, d: new Date().toLocaleString(locale()) }))} ${esc(t('printHint'))}</p>\n</body>\n</html>\n`;
}

function cutSheetHtml() {
  const { result, parts } = state.cut;
  const { problem, optimized } = result;
  const W = problem.sheet.w;
  const H = problem.sheet.h;
  const byId = new Map(parts.map((p) => [String(p.id), p]));
  let body = `<h1>${esc(t('cutSheetTitle'))}</h1>`;
  body += `<p>${esc(t('cutSheetIntro', { w: nf(W), h: nf(H), k: nf(problem.kerf, 1), s: nf(optimized.sheetCount), p: nf(optimized.wastePct, 2), m: t(problem.cutMode === 'guillotine' ? 'cutModeGuillotine' : 'cutModeFree') }))}</p>`;
  body += `<table><thead><tr><th>${esc(t('colPart'))}</th><th>${esc(t('colLabel'))}</th><th class="r">${esc(t('colW'))}</th><th class="r">${esc(t('colH'))}</th><th class="r">${esc(t('colQty'))}</th></tr></thead><tbody>`;
  for (const p of parts.filter((x) => Math.floor(num(x.qty)) > 0)) {
    body += `<tr><td class="num">${esc(p.id)}</td><td>${esc(partLabel(p))}</td><td class="num r">${esc(p.w)}</td><td class="num r">${esc(p.h)}</td><td class="num r">${esc(p.qty)}</td></tr>`;
  }
  body += '</tbody></table>';
  optimized.sheets.forEach((sheet, si) => {
    const fs = Math.round(H * 0.05);
    let svg = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg"><rect x="0" y="0" width="${W}" height="${H}" fill="#e6e3d8" stroke="#56615a" stroke-width="${W / 300}"/>`;
    for (const pl of sheet.placements) {
      svg += `<rect x="${pl.x}" y="${pl.y}" width="${pl.w}" height="${pl.h}" fill="${PRINT_COLOURS[pl.type % 10]}" stroke="#17201b" stroke-width="${W / 500}"/>`;
      if (pl.w > fs * 2 && pl.h > fs * 1.2) svg += `<text x="${pl.x + pl.w / 2}" y="${pl.y + pl.h / 2}" font-size="${fs}" font-family="Consolas,monospace" text-anchor="middle" dominant-baseline="central" fill="#10160f">${esc(pl.id)}</text>`;
    }
    svg += '</svg>';
    body += `<section class="sheet"><h2>${esc(t('sheetsUnit'))} ${si + 1} / ${optimized.sheetCount} &middot; ${esc(t('waste'))} ${nf(sheet.wastePct, 1)} %</h2>${svg}`;
    body += `<table><thead><tr><th>#</th><th>${esc(t('colPart'))}</th><th>${esc(t('colLabel'))}</th><th class="r">X (mm)</th><th class="r">Y (mm)</th><th class="r">${esc(t('colW'))}</th><th class="r">${esc(t('colH'))}</th><th>${esc(t('colRotated'))}</th></tr></thead><tbody>`;
    sheet.placements.forEach((pl, k) => {
      const part = byId.get(String(pl.id));
      body += `<tr><td class="num">${k + 1}</td><td class="num">${esc(pl.id)}</td><td>${esc(part ? partLabel(part) : pl.label)}</td><td class="num r">${nf(pl.x, 1)}</td><td class="num r">${nf(pl.y, 1)}</td><td class="num r">${nf(pl.w)}</td><td class="num r">${nf(pl.h)}</td><td>${esc(t(pl.rotated ? 'yes' : 'no'))}</td></tr>`;
    });
    body += '</tbody></table></section>';
  });
  body += `<p class="sign">${esc(t('signature'))}</p>`;
  return printDocument(`${t('cutSheetTitle')} | ${state.preset}`, body);
}

// --------------------------------------------------------------------- cvrp

const CVRP_STOP_LIMIT = 39; // + depot = 40 points, the route-matrix limit of the server
let fleetMap = null;

const PROVIDER_KEYS = {
  google: 'provGoogle',
  'google-routes': 'provGoogle',
  nominatim: 'provNominatim',
  local: 'provLocal',
  osrm: 'provOsrm',
  'osm-osrm': 'provOsrm',
  haversine: 'provHaversine',
  estimate: 'provEstimate',
  straight: 'provStraight',
  mixed: 'provMixed',
  none: 'provNone',
  euclidean: 'provEuclid',
  matrix: 'provMatrix',
  embedded: 'provEmbedded',
};
const providerName = (p) => t(PROVIDER_KEYS[p] || 'provMatrix');

function fmtDuration(min) {
  if (!Number.isFinite(min)) return '-';
  const total = Math.round(min);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h ? t('durHM', { h: nf(h), m }) : t('durM', { m });
}

function loadCvrpPreset(key) {
  const preset = qf.cvrp.CVRP_PRESETS[key] || qf.cvrp.CVRP_PRESETS.istanbul_osb;
  state.cvrpPreset = preset.key;
  state.cvrp = null;
  state.addr = null;
  cancelRoads();
  showError('cvrp', null);
  if (preset.kind === 'grid') {
    state.fleet = { kind: 'grid' };
    $('cvrpN').value = preset.customers;
    $('cvrpNOut').textContent = String(preset.customers);
    $('cvrpSeed').value = preset.seed;
  } else {
    const road = preset.roadTable;
    state.fleet = {
      kind: 'geo',
      depot: { ...preset.depot },
      stops: preset.stops.map((s) => ({ ...s })),
      road: road ? { provider: road.provider || 'embedded', km: road.km, min: road.min || null, fetchedAt: road.fetchedAt || null } : null,
      geometries: null,
      geomCache: {},
    };
    $('cvrpCap').value = preset.capacity;
  }
  $('cvrpK').value = preset.vehicles;
  $('cvrpKOut').textContent = String(preset.vehicles);
  const grid = preset.kind === 'grid';
  $('cvrpGridFields').hidden = !grid;
  $('cvrpStopsBox').hidden = grid;
  $('cvrpLive').hidden = grid || isFile;
  $('cvrpGoogle').hidden = grid;
  $('cvrpRoadBar').hidden = grid;
  $('mapAddStop').hidden = grid;
  $('mapBasemap').hidden = grid || isFile;
  if (grid) setAddStops(false);
  $('cvrpCap').disabled = grid;
  for (const btn of document.querySelectorAll('[data-cvrp-preset]')) btn.setAttribute('aria-pressed', String(btn.dataset.cvrpPreset === state.cvrpPreset));
  renderStops();
  renderAddrResults();
  renderRoadBar();
}

function renderStops() {
  const f = state.fleet;
  const box = $('cvrpStops');
  if (!f || f.kind !== 'geo') {
    box.innerHTML = '';
    $('cvrpStopCount').textContent = '';
    return;
  }
  const coords = (p) => `${Number(p.lat).toFixed(4)}, ${Number(p.lng).toFixed(4)}`;
  let html = `<div class="stop-card depot-card"><span class="stop-id">D</span><span class="stop-name">${esc(f.depot.label)}<small class="num">${coords(f.depot)}</small></span><span class="stop-tag">${esc(t('depot'))}</span></div>`;
  html += f.stops
    .map(
      (s, i) => `<div class="stop-card" data-stop="${i}">
        <span class="stop-id">${i + 1}</span>
        <span class="stop-name">${esc(s.label)}<small class="num">${coords(s)}</small></span>
        <label class="stop-demand"><span>${esc(t('colDemand'))}</span><input type="number" min="0" max="100000" step="1" inputmode="numeric" data-demand="${i}" value="${esc(s.demand)}" aria-label="${esc(t('colDemand'))} ${esc(s.label)}"></label>
        <div class="stop-windows"><label>Başlangıç<input type="time" data-window-field="windowStart" aria-label="${esc(s.label)} teslimat başlangıcı" value="${esc(s.windowStart || '')}"></label><label>Bitiş<input type="time" data-window-field="windowEnd" aria-label="${esc(s.label)} teslimat bitişi" value="${esc(s.windowEnd || '')}"></label><label>Servis dk<input type="number" min="0" max="480" data-window-field="serviceMin" aria-label="${esc(s.label)} servis dk" value="${num(s.serviceMin)}"></label></div>
        <button type="button" class="row-del" data-stop-del="${i}" aria-label="${esc(t('removeStop'))} ${esc(s.label)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button>
      </div>`,
    )
    .join('');
  box.innerHTML = html;
  const total = f.stops.reduce((a, s) => a + Math.max(0, num(s.demand)), 0);
  $('cvrpStopCount').textContent = t('stopsCount', { n: f.stops.length, d: nf(total) });
}

const FACTORY_FLEET_INPUTS = {
  vehicles: 'cvrpK', capacity: 'cvrpCap', customers: 'cvrpN', seed: 'cvrpSeed',
  fuel: 'cvrpFuel', fuelPrice: 'cvrpPrice', driverCost: 'fleetDriverCost', days: 'cvrpDays', fx: 'cvrpFx',
};
function snapshotFactoryFleet() {
  const f = state.fleet;
  return {
    ...Object.fromEntries(Object.entries(FACTORY_FLEET_INPUTS).map(([k, id]) => [k, Number($(id).value)])),
    preset: state.cvrpPreset, kind: f.kind, objective: state.cvrpObjective, traffic: state.cvrpTraffic,
    departureClock: $('fleetDeparture').value,
    depot: f.kind === 'geo' ? { ...f.depot } : null,
    stops: f.kind === 'geo' ? f.stops.map(s => ({ ...s, demand: Number(s.demand), windowStart: s.windowStart || '', windowEnd: s.windowEnd || '', serviceMin: Number(s.serviceMin || 0) })) : [],
  };
}
function restoreFactoryFleet(f) {
  loadCvrpPreset(f.preset); // Cancels old requests and restores mode-specific controls.
  state.fleet = f.kind === 'geo' ? { kind: 'geo', depot: { ...f.depot }, stops: f.stops.map(s => ({ ...s })), road: null, geometries: null, geomCache: {} } : { kind: 'grid' };
  for (const [k, id] of Object.entries(FACTORY_FLEET_INPUTS)) $(id).value = f[k];
  $('cvrpKOut').textContent = String(f.vehicles); $('cvrpNOut').textContent = String(f.customers);
  state.cvrpObjective = f.objective; state.cvrpTraffic = f.traffic;
  $('fleetDeparture').value = f.departureClock;
  state.cvrpDirty = false; state.cvrpFit = true;
  syncTrafficControls(); renderStops(); renderRoadBar(); runCvrp();
}

function renderProvider() {
  const box = $('cvrpProvider');
  if (isFile) {
    box.textContent = t('providerFile');
    return;
  }
  const c = state.mapConfig;
  box.textContent = c ? t('providerServer', { p: providerName(c.provider), g: t(c.googleConfigured ? 'yes' : 'no') }) : '';
}

async function loadMapConfig() {
  if (isFile) return;
  try {
    const response = await fetch('/api/map-config', { headers: { Accept: 'application/json' } });
    if (response.ok) state.mapConfig = await response.json();
  } catch {
    state.mapConfig = null;
  }
  renderProvider();
  renderRoadBar();
}

/** Stops changed: the road table and the route geometry no longer match, solve again. */
function fleetChanged(keepView = false) {
  const f = state.fleet;
  if (f) {
    f.road = null;
    f.geometries = null;
    f.geomCache = {};
  }
  renderStops();
  state.cvrpFit = !keepView;
  solveCvrp(false, keepView);
}

function fleetInstance() {
  const vehicles = clampInt($('cvrpK').value, 1, 5, 4);
  const f = state.fleet;
  if (!f || f.kind === 'grid') {
    const customers = clampInt($('cvrpN').value, 8, 40, 24);
    const seed = clampInt($('cvrpSeed').value, 1, 999999, 2026);
    const instance = qf.cvrp.randomCvrpInstance({ customers, vehicles, seed });
    $('cvrpCap').value = instance.capacity;
    return instance;
  }
  if (f.stops.length < 2) throw new Error(t('errFewStops'));
  const capacity = Math.max(1, num($('cvrpCap').value, 60));
  const depot = { ...f.depot };
  const customers = f.stops.map((s, i) => ({ id: i + 1, label: s.label, lat: Number(s.lat), lng: Number(s.lng), demand: Math.max(0, num(s.demand)), windowStart: s.windowStart || '', windowEnd: s.windowEnd || '', serviceMin: num(s.serviceMin) }));
  const big = customers.find((c) => c.demand > capacity);
  if (big) throw new Error(t('errDemandCap', { s: big.label, d: nf(big.demand), c: nf(capacity) }));
  const instance = { depot, customers, vehicles, capacity, departureClock: $('fleetDeparture').value || '13:00' };
  if (f.road && Array.isArray(f.road.km) && f.road.km.length === customers.length + 1) {
    instance.distanceMatrix = f.road.km;
    // Free-flow minutes go in; the compiler applies the corridor model of the chosen
    // departure. Google live minutes are used only for the departure they were fetched for.
    const freeMin = f.road.static || f.road.min;
    if (f.road.trafficSource === 'google-live' && f.road.profile === state.cvrpTraffic && f.road.min) {
      instance.durationMatrix = f.road.min;
      instance.staticDurationMatrix = freeMin;
      instance.trafficSource = 'google-live';
    } else if (freeMin) instance.durationMatrix = freeMin;
    instance.source = f.road.provider;
  } else {
    const est = qf.cvrp.estimateRoadMatrix([depot, ...customers]);
    instance.distanceMatrix = est.km;
    instance.durationMatrix = est.min;
    instance.source = 'estimate';
  }
  return instance;
}

function runCvrp(keepView = false) {
  showError('cvrp', null);
  try {
    const instance = fleetInstance();
    const result = qf.cvrp.solveCvrp(instance, {
      solver: 'dsb',
      seed: 1,
      sb: { steps: 400, nTrajectories: 24 },
      optimizeBy: state.cvrpObjective,
      trafficProfile: state.cvrpTraffic,
      trafficFuel: true,
      fuelCostPerKm: Math.max(0, num($('cvrpFuel').value, 12)) * Math.max(0, num($('cvrpPrice').value, 55)) / 100,
      driverCostPerMin: Math.max(0, num($('fleetDriverCost').value, 9)),
    });
    const f = state.fleet;
    const key = routesKey(result);
    let geometries = f && f.geometries && f.geometries.forKey === key ? f.geometries : null;
    if (!geometries && f && f.geomCache && f.geomCache[key]) geometries = f.geomCache[key];
    state.cvrp = { result, geometries };
    state.cvrpDirty = false;
    if (!keepView) state.cvrpFit = true;
  } catch (err) {
    state.cvrp = null;
    showError('cvrp', String(err.message || err));
  }
  renderCvrp();
}

const routeLists = (plan) => plan.routes.map((r) => [0, ...r.indices.map((i) => i + 1), 0]);
const routesKey = (result) => JSON.stringify([routeLists(result.optimized), routeLists(result.baseline)]);

// ------------------------------------------------- real road network (v0.4.0)
//
// Under http(s) every real-map solve is followed automatically by the real road
// pipeline: POST /api/route-matrix (OSRM or Google km + minutes), solve again on
// that matrix, then POST /api/route-matrix with skipMatrix for the street, motorway
// and bridge polylines of both plans. The quick first solve is drawn faint while
// the request runs; answers that arrive after a newer request started are ignored
// (roadReqSeq). Under file:// nothing is fetched and the estimate stays.

const GOOGLE_KEY_RE = /^[A-Za-z0-9_-]{20,128}$/; // same rule as server/maps.mjs
const KEY_STORE = 'quboforge.gmapsKey';
let roadReqSeq = 0;

function roadsWanted() {
  return !isFile && Boolean(state.fleet) && state.fleet.kind === 'geo';
}

/** The browser-side Google key (validated), or undefined for the free OSM / OSRM chain. */
function currentKey() {
  return state.gkey && GOOGLE_KEY_RE.test(state.gkey) ? state.gkey : undefined;
}

const googleOnServer = () => Boolean(state.mapConfig && state.mapConfig.googleConfigured);

/** Does the cached road matrix still fit the stops, the key and (for live Google minutes) the departure? */
function roadMatrixFits(f) {
  const road = f && f.road;
  if (!road || !road.live || !Array.isArray(road.km) || road.km.length !== f.stops.length + 1) return false;
  if ((road.keyUsed || '') !== (currentKey() || '')) return false;
  if (road.trafficSource === 'google-live' && road.profile !== state.cvrpTraffic) return false;
  return true;
}

/** Forget every pending road request (new recipe): their answers will be ignored. */
function cancelRoads() {
  roadReqSeq++;
  state.road = { phase: 'idle' };
  delete document.body.dataset.busy;
  renderRoadBar();
}

/** Solve now (quick view), then pull the real roads in the background when served over http. */
function solveCvrp(forceMatrix = false, keepView = false) {
  withBusy($('cvrpRun'), () => runCvrp(keepView), () => {
    if (roadsWanted()) realRoads(forceMatrix);
  });
  if (state.cvrp) invalidateFleetPlan();
}

/** Real road matrix, solve on it, then the road geometry of both plans. */
async function realRoads(forceMatrix = false) {
  const f = state.fleet;
  if (!roadsWanted() || !f) return;
  const seq = ++roadReqSeq;
  const stale = () => seq !== roadReqSeq || state.fleet !== f;
  const apiKey = currentKey();
  const points = [f.depot, ...f.stops].map((p) => ({ lat: Number(p.lat), lng: Number(p.lng) }));
  state.road = { phase: 'loading', google: Boolean(apiKey) || googleOnServer() };
  document.body.dataset.busy = '1';
  renderRoadBar();
  if (state.cvrp) renderCvrp(); // the quick plan turns faint under the status pill
  try {
    if (forceMatrix || !roadMatrixFits(f)) {
      const matrix = await postJson('/api/route-matrix', { points, apiKey, trafficProfile: state.cvrpTraffic });
      if (stale()) return;
      f.road = {
        provider: matrix.provider,
        km: matrix.distanceMatrixKm,
        min: matrix.durationMatrixMin,
        static: matrix.staticDurationMatrixMin || null,
        trafficSource: matrix.trafficSource || 'none',
        profile: matrix.trafficProfile || state.cvrpTraffic,
        keyUsed: apiKey || '',
        live: true,
      };
      f.geometries = null;
      f.geomCache = {};
      runCvrp(true);
    }
    if (!state.cvrp) throw new Error(state.errors.cvrp || 'no plan');
    const { result } = state.cvrp;
    const key = routesKey(result);
    let geoms = (f.geomCache && f.geomCache[key]) || null;
    if (!geoms) {
      const forge = routeLists(result.optimized);
      const classic = routeLists(result.baseline);
      const routes = forge.length + classic.length <= 24 ? forge.concat(classic) : forge;
      const geo = await postJson('/api/route-matrix', { points, apiKey, routes, skipMatrix: true });
      if (stale() || !state.cvrp || state.cvrp.result !== result) return;
      if (Array.isArray(geo.geometries)) {
        geoms = {
          forKey: key,
          provider: geo.geometryProvider,
          forge: geo.geometries.slice(0, forge.length).map((g) => g.points),
          classic: routes.length > forge.length ? geo.geometries.slice(forge.length).map((g) => g.points) : null,
        };
        f.geomCache = f.geomCache || {};
        f.geomCache[key] = geoms;
      }
    }
    if (geoms) {
      f.geometries = geoms;
      state.cvrp.geometries = geoms;
    }
    state.road = {
      phase: f.road && f.road.provider === 'haversine' ? 'fallback' : 'done',
      provider: f.road ? f.road.provider : null,
      geometryProvider: geoms ? geoms.provider || 'straight' : 'straight',
      trafficSource: f.road ? f.road.trafficSource : 'none',
    };
  } catch (err) {
    if (stale()) return;
    state.road = { phase: 'failed', message: String((err && err.message) || err) };
  } finally {
    if (seq === roadReqSeq) {
      delete document.body.dataset.busy;
      if (state.road.phase === 'loading') state.road = { phase: 'idle' };
      renderRoadBar();
      renderCvrp();
    }
  }
}

/** The always-visible road / traffic source bar above the fleet studio. */
function renderRoadBar() {
  const bar = $('cvrpRoadBar');
  if (!bar) return;
  const badge = $('cvrpRoadBadge');
  const road = state.road || { phase: 'idle' };
  const keyOn = Boolean(currentKey());
  const googleOn = keyOn || googleOnServer();
  let badgeState = 'osm';
  let badgeText = t('roadBadgeOsm');
  if (isFile) {
    badgeState = 'offline';
    badgeText = t('roadBadgeFile');
  } else if (road.phase === 'fallback' || road.phase === 'failed') {
    badgeState = 'fallback';
    badgeText = t('roadBadgeFallback');
  } else if (googleOn && (road.phase !== 'done' || road.provider === 'google')) {
    badgeState = 'google';
    badgeText = t(keyOn ? 'roadBadgeGoogle' : 'roadBadgeGoogleServer');
  }
  if (road.phase === 'snapshot') { badgeState = 'embedded'; badgeText = road.provider === 'estimate' ? (state.lang === 'tr' ? 'Açılış: mesafe ve süre tahmini' : 'Opening: estimated distance and time') : (state.lang === 'tr' ? 'Açılış: kayıtlı yol tablosu' : 'Opening: recorded road table'); }
  badge.dataset.state = badgeState;
  $('cvrpRoadBadgeText').textContent = badgeText;
  let status = '';
  if (road.phase === 'snapshot') status = state.lang === 'tr' ? 'İstanbul OSB örnek senaryosu: koordinatlardan mesafe tahmini (Haversine ×1,28), 40 km/sa serbest hız ve öğle trafik modeli. Canlı veri değildir; gerçek yol için yeniden hesaplayın.' : 'Istanbul OSB example: coordinate-based distance estimate (Haversine ×1.28), 40 km/h free-flow speed and midday traffic model. Recompute to fetch real roads.';
  else if (isFile) status = t('roadFileNote');
  else if (road.phase === 'loading') status = t(road.google ? 'roadLoadingGoogle' : 'roadLoading');
  else if (road.phase === 'done' || road.phase === 'fallback') status = t('roadDone', { p: providerName(road.provider || 'estimate'), g: providerName(road.geometryProvider || 'straight') });
  else if (road.phase === 'failed') status = t('roadFailed', { m: road.message || '-' });
  $('cvrpRoadText').textContent = status;
  $('cvrpKeyBtnText').textContent = t(keyOn ? 'gmapsKeyChange' : 'gmapsKeyBtn');
  const pill = $('cvrpRoadStatus');
  pill.hidden = road.phase !== 'loading';
  $('cvrpRoadStatusText').textContent = t(road.google ? 'roadLoadingGoogle' : 'roadLoading');
  const msg = $('cvrpKeyMsg');
  msg.textContent = state.gkeyMsg ? t(state.gkeyMsg.key) : '';
  msg.classList.toggle('error', Boolean(state.gkeyMsg && state.gkeyMsg.error));
}

function storeKey(key) {
  try {
    if (key) sessionStorage.setItem(KEY_STORE, key);
    else sessionStorage.removeItem(KEY_STORE);
  } catch {
    /* sessionStorage unavailable: the key lives only in this page */
  }
}

/** Apply the Google key typed into #cvrpKey: validate it locally, never send a malformed key. */
function applyKey() {
  const raw = $('cvrpKey').value.trim();
  if (!raw) {
    state.gkeyMsg = { key: 'gmapsKeyEmpty', error: true };
    renderRoadBar();
    return;
  }
  if (!GOOGLE_KEY_RE.test(raw)) {
    state.gkeyMsg = { key: 'gmapsKeyInvalid', error: true };
    renderRoadBar();
    return;
  }
  if (isFile) {
    state.gkeyMsg = { key: 'gmapsKeyFileMode', error: true };
    renderRoadBar();
    return;
  }
  state.gkey = raw;
  storeKey($('cvrpKeyRemember').checked ? raw : '');
  state.gkeyMsg = { key: 'gmapsKeySet', error: false };
  renderRoadBar();
  if (roadsWanted()) solveCvrp(true, true);
}

function clearKey() {
  const had = Boolean(state.gkey);
  state.gkey = '';
  $('cvrpKey').value = '';
  $('cvrpKeyRemember').checked = false;
  storeKey('');
  state.gkeyMsg = { key: 'gmapsKeyRemoved', error: false };
  renderRoadBar();
  if (had && roadsWanted()) solveCvrp(true, true);
}

function restoreKey() {
  let saved = null;
  try {
    saved = sessionStorage.getItem(KEY_STORE);
  } catch {
    saved = null;
  }
  if (saved && GOOGLE_KEY_RE.test(saved)) {
    state.gkey = saved;
    $('cvrpKey').value = saved;
    $('cvrpKeyRemember').checked = true;
  }
}

/** Map click in "add stop" mode: a new stop at that coordinate, then the real road route. */
function addStopAt(lat, lng) {
  const f = state.fleet;
  if (!f || f.kind !== 'geo' || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
  if (f.stops.length >= CVRP_STOP_LIMIT) {
    showError('cvrp', t('stopLimit', { n: CVRP_STOP_LIMIT }));
    return;
  }
  f.stops.push({ label: t('pickedStop', { n: f.stops.length + 1 }), lat, lng, demand: 8 });
  fleetChanged(true);
}

function setAddStops(on) {
  state.addStops = Boolean(on);
  $('mapAddStop').setAttribute('aria-pressed', String(state.addStops));
  $('cvrpAddHint').hidden = !state.addStops;
  if (fleetMap) fleetMap.setAddMode(state.addStops);
}

function setBasemap(mode) {
  state.basemap = mode === 'dark' ? 'dark' : 'light';
  store('basemap', state.basemap);
  for (const btn of document.querySelectorAll('[data-basemap]')) btn.setAttribute('aria-pressed', String(btn.dataset.basemap === state.basemap));
  if (fleetMap) fleetMap.setBasemap(state.basemap);
}

async function searchAddress() {
  const query = $('cvrpAddr').value.trim();
  if (query.length < 2) return;
  let results = [];
  let provider = 'none';
  let note = '';
  if (!isFile) {
    try {
      const out = await postJson('/api/geocode', { query, apiKey: currentKey() });
      results = out.results || [];
      provider = out.provider || 'none';
    } catch (err) {
      note = String(err.message || err);
    }
  }
  if (!results.length) {
    results = qf.cvrp.searchGazetteer(query, 6);
    provider = results.length ? 'local' : 'none';
  }
  state.addr = { results, provider, note };
  renderAddrResults();
}

function renderAddrResults() {
  const box = $('cvrpAddrResults');
  const a = state.addr;
  if (!a) {
    box.innerHTML = '';
    return;
  }
  if (!a.results.length) {
    box.innerHTML = `<p class="hint">${esc(t('addrNone'))}${a.note ? ` (${esc(a.note)})` : ''}</p>`;
    return;
  }
  box.innerHTML =
    `<p class="hint">${esc(t('addrProvider', { p: providerName(a.provider) }))}</p>` +
    a.results
      .map(
        (r, i) => `<div class="addr-hit"><span class="stop-name">${esc(r.label)}<small class="num">${Number(r.lat).toFixed(5)}, ${Number(r.lng).toFixed(5)}</small></span>
          <button type="button" class="btn small" data-addr-add="${i}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg><span>${esc(t('addStop'))}</span></button>
          <button type="button" class="btn small ghost" data-addr-depot="${i}"><span>${esc(t('setDepot'))}</span></button></div>`,
      )
      .join('');
}

const shortLabel = (label) => String(label).split(',').slice(0, 2).join(',').trim().slice(0, 60);

function useAddress(index, asDepot) {
  const f = state.fleet;
  const hit = state.addr && state.addr.results[index];
  if (!f || f.kind !== 'geo' || !hit) return;
  const point = { label: shortLabel(hit.label), lat: Number(hit.lat), lng: Number(hit.lng) };
  if (asDepot) f.depot = point;
  else {
    if (f.stops.length >= CVRP_STOP_LIMIT) {
      showError('cvrp', t('stopLimit', { n: CVRP_STOP_LIMIT }));
      return;
    }
    f.stops.push({ ...point, demand: 8 });
  }
  state.addr = null;
  $('cvrpAddr').value = '';
  renderAddrResults();
  fleetChanged();
}

function setStopsMessage(text, isError = false) {
  const box = $('cvrpCsvMsg');
  box.textContent = text;
  box.classList.toggle('error', isError);
}

async function importStops(replace) {
  const f = state.fleet;
  if (!f || f.kind !== 'geo') return;
  const parsed = qf.dataImport.parseStopsText($('cvrpCsv').value, { maxRows: CVRP_STOP_LIMIT });
  const lines = parsed.errors.slice(0, 3).map((e) => t('importLine', { l: e.line, m: e.message }));
  if (!parsed.stops.length) {
    setStopsMessage([t('importEmpty'), ...lines].join(' '), true);
    return;
  }
  const apiKey = currentKey();
  const added = [];
  const unresolved = [];
  let k = 0;
  for (const row of parsed.stops) {
    k++;
    if (Number.isFinite(row.lat) && Number.isFinite(row.lng)) {
      added.push({ ...row });
      continue;
    }
    setStopsMessage(t('geocodeProgress', { k, n: parsed.stops.length }));
    let hit = null;
    if (!isFile) {
      try {
        const out = await postJson('/api/geocode', { query: row.address, apiKey });
        hit = out.results && out.results[0];
      } catch {
        hit = null;
      }
    }
    if (!hit) hit = qf.cvrp.searchGazetteer(row.address, 1)[0] || qf.cvrp.searchGazetteer(row.label, 1)[0] || null;
    if (hit) added.push({ label: row.label, lat: Number(hit.lat), lng: Number(hit.lng), demand: row.demand });
    else unresolved.push(row.label);
  }
  const base = replace ? [] : f.stops;
  const room = Math.max(0, CVRP_STOP_LIMIT - base.length);
  if (base.length + Math.min(room, added.length) < 2) {
    setStopsMessage(t('errFewStops'), true);
    return;
  }
  f.stops = base.concat(added.slice(0, room));
  const msg = [t('importStopsMsg', { a: Math.min(room, added.length), u: unresolved.length, e: parsed.errors.length })];
  if (unresolved.length) msg.push(unresolved.slice(0, 5).join(', '));
  if (added.length > room) msg.push(t('stopLimit', { n: CVRP_STOP_LIMIT }));
  setStopsMessage([...msg, ...lines].join(' '));
  fleetChanged();
}

function stopsSampleCsv() {
  const f = state.fleet && state.fleet.kind === 'geo' ? state.fleet : null;
  const head = state.lang === 'tr' ? 'Ad;Enlem;Boylam;Talep kg;Başlangıç;Bitiş;Servis dk' : 'Name;Latitude;Longitude;Demand kg;Window start;Window end;Service min';
  const dec = (v) => (state.lang === 'tr' ? String(v).replace('.', ',') : String(v));
  const rows = (f ? f.stops.slice(0, 4) : []).map((s) => `${s.label};${dec(s.lat)};${dec(s.lng)};${s.demand};13:00;22:00;5`);
  return `﻿${head}\r\n${rows.join('\r\n')}\r\n`;
}

function driverSheetHtml() {
  const { result } = state.cvrp;
  const inst = result.instance;
  const rows = qf.cvrp.dispatchRows(result);
  let body = `<h1>${esc(t('driverSheetTitle'))}</h1><p>${esc(inst.depot.label || t('depot'))} &middot; ${esc(providerName(inst.source))} &middot; ${esc(t('vehicleCap'))} ${nf(inst.capacity)}</p>`;
  result.optimized.routes.forEach((route, v) => {
    const links = inst.geo ? qf.cvrp.googleMapsRouteUrls(inst, route) : [];
    const dur = route.durationMin !== undefined ? ` &middot; ${esc(fmtDuration(route.durationMin))}` : '';
    body += `<h2>${esc(t('vehicleN', { k: v + 1 }))} &middot; ${route.stops.length} ${esc(t('stopsUnit'))} &middot; ${nf(route.distance, 1)} km${dur} &middot; ${nf(route.load)} / ${nf(inst.capacity)}</h2>`;
    body += `<table><thead><tr><th class="r">${esc(t('colSeq'))}</th><th>${esc(t('colStop'))}</th><th>${esc(t('colLatLng'))}</th><th class="r">${esc(t('colDemand'))}</th><th class="r">${esc(t('colCumLoad'))}</th><th class="r">${esc(t('colLegKm'))}</th><th class="r">${esc(t('colLegMin'))}</th><th>Servis başlangıcı</th><th>Bekleme / gecikme dk</th><th>Pencere / servis dk</th><th>${esc(t('signature'))}</th></tr></thead><tbody>`;
    for (const r of rows.filter((x) => x.vehicle === v + 1)) {
      const ll = r.lat === null ? '-' : `${r.lat.toFixed(5)}, ${r.lng.toFixed(5)}`;
      body += `<tr><td class="num r">${r.seq}</td><td>${esc(r.stopId === 0 ? `${t('depot')}: ${r.label}` : r.label)}</td><td class="num">${ll}</td><td class="num r">${nf(r.demand)}</td><td class="num r">${nf(r.load)}</td><td class="num r">${r.legKm === null ? '-' : nf(r.legKm, 1)}</td><td class="num r">${r.legMin === null ? '-' : nf(r.legMin)}</td><td>${r.startMin != null ? esc(clockPlus('00:00', r.startMin)) : '-'}</td><td>${nf(r.waitMin || 0)} / ${nf(r.lateMin || 0)}</td><td>${r.windowStart != null ? esc(clockPlus('00:00', r.windowStart)) : '—'} – ${r.windowEnd != null ? esc(clockPlus('00:00', r.windowEnd)) : '—'} / ${nf(r.serviceMin || 0)}</td><td></td></tr>`;
    }
    body += '</tbody></table>';
    links.forEach((u, j) => {
      body += `<p><a href="${esc(u)}">${esc(links.length > 1 ? t('gmapsOpenPart', { k: j + 1, n: links.length }) : t('gmapsOpen'))}</a></p>`;
    });
  });
  return printDocument(`${t('driverSheetTitle')} | ${state.cvrpPreset}`, body);
}

function mapSvg(instance, plan, title) {
  const pts = [instance.depot, ...instance.customers];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  const size = Math.max(maxX - minX, maxY - minY, 1);
  const pad = size * 0.06;
  const X = (x) => r2(x - minX);
  const Y = (y) => r2(maxY - y);
  let out = `<svg viewBox="${r2(-pad)} ${r2(-pad)} ${r2(maxX - minX + 2 * pad)} ${r2(maxY - minY + 2 * pad)}" role="img" aria-label="${esc(title)}">`;
  const stepGrid = size > 60 ? 20 : size > 30 ? 10 : 5;
  for (let g = Math.ceil(minX / stepGrid) * stepGrid; g <= maxX + 1e-9; g += stepGrid) out += `<line class="grid-line" x1="${X(g)}" y1="0" x2="${X(g)}" y2="${r2(maxY - minY)}" />`;
  for (let g = Math.ceil(minY / stepGrid) * stepGrid; g <= maxY + 1e-9; g += stepGrid) out += `<line class="grid-line" x1="0" y1="${Y(g)}" x2="${r2(maxX - minX)}" y2="${Y(g)}" />`;
  const owner = new Map();
  plan.routes.forEach((route, r) => {
    const line = [`${X(instance.depot.x)},${Y(instance.depot.y)}`];
    for (const idx of route.indices) {
      const c = instance.customers[idx];
      line.push(`${X(c.x)},${Y(c.y)}`);
      owner.set(idx, r);
    }
    line.push(line[0]);
    out += `<polyline class="route s${r % 10}" points="${line.join(' ')}" />`;
  });
  instance.customers.forEach((c, idx) => {
    const r = owner.get(idx) ?? 0;
    const radius = size * (0.011 + Math.min(30, c.demand) * 0.0007);
    out += `<circle class="stop s${r % 10}" cx="${X(c.x)}" cy="${Y(c.y)}" r="${radius.toFixed(3)}" />`;
    out += `<text class="stop-label" x="${r2(X(c.x) + radius + size * 0.008)}" y="${r2(Y(c.y) - radius)}" font-size="${(size * 0.034).toFixed(2)}">${esc(c.id)}</text>`;
  });
  const d = size * 0.022;
  out += `<rect class="depot" x="${r2(X(instance.depot.x) - d)}" y="${r2(Y(instance.depot.y) - d)}" width="${r2(2 * d)}" height="${r2(2 * d)}" /><title>${esc(t('depot'))}</title></svg>`;
  return out;
}

function mapData(result) {
  const inst = result.instance;
  const classic = state.cvrpLayer === 'classic';
  const plan = classic ? result.baseline : result.optimized;
  const geoms = state.cvrp.geometries ? state.cvrp.geometries[classic ? 'classic' : 'forge'] : null;
  // hover / tap box: name, load, vehicle and visit order of every stop in the shown plan
  const visit = new Map();
  plan.routes.forEach((r, v) => r.indices.forEach((idx, s) => visit.set(idx, { v: v + 1, s: s + 1 })));
  const tipOf = (c, idx) => {
    const at = visit.get(idx);
    return [`${c.id}. ${c.label ?? String(c.id)}`, t('tipLoad', { d: nf(c.demand) }), at ? t('tipVisit', { v: at.v, s: at.s }) : t('tipNotPlanned')];
  };
  return {
    geo: Boolean(inst.geo),
    pending: state.road.phase === 'loading' && !geoms && Boolean(inst.geo),
    labels: { depot: t('depotBadge') },
    depot: inst.depot,
    stops: inst.customers.map((c, idx) => ({ id: c.id, label: c.label ?? String(c.id), lat: c.lat, lng: c.lng, x: c.x, y: c.y, demand: c.demand, tip: tipOf(c, idx) })),
    routes: plan.routes.map((r, k) => ({
      indices: r.indices,
      geometry: geoms && geoms[k] ? geoms[k] : null,
      dashed: classic,
      legs: Array.isArray(r.legs) ? r.legs.map((l) => l.congestion || 'free') : null,
    })),
  };
}

/** "08:30" + minutes -> "09:12" (wraps past midnight). */
function clockPlus(clock, minutes) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(clock || ''));
  if (!m || !Number.isFinite(minutes)) return null;
  const total = (((Number(m[1]) * 60 + Number(m[2]) + Math.round(minutes)) % 1440) + 1440) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

/** One card per vehicle: the stops in driving order with leg km / time, plus Google Maps navigation. */
function renderDrivers(result) {
  const inst = result.instance;
  const rows = qf.cvrp.dispatchRows(result);
  const clock = inst.departureClock || null;
  const eta = (cumMin) => {
    if (cumMin === null || cumMin === undefined) return '';
    return clock ? clockPlus(clock, cumMin) : `+${fmtDuration(cumMin)}`;
  };
  const pinIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-6-5.6-6-11a6 6 0 0 1 12 0c0 5.4-6 11-6 11z" /><circle cx="12" cy="10" r="2.2" /></svg>';
  $('cvrpDrivers').innerHTML = result.optimized.routes
    .map((r, k) => {
      let links = '';
      if (inst.geo) {
        const urls = qf.cvrp.googleMapsRouteUrls(inst, r);
        links = urls
          .map(
            (u, j) => `<a class="btn gmaps gmaps-nav" href="${esc(u)}" target="_blank" rel="noopener noreferrer">${pinIcon}<span>${esc(urls.length > 1 ? t('gmapsNavPart', { k: j + 1, n: urls.length }) : t('gmapsNav'))}</span></a>`,
          )
          .join('');
        if (!state.cvrpDirty && result.validation.optimized.ok) {
          const shareIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 11.5a9 9 0 0 1-9 9 9.5 9.5 0 0 1-4-.9L3 21l1.4-5a9 9 0 1 1 16.6-4.5zM8 8c0 4 4 8 8 8l1-3-3-1-1 1-2-2 1-1-1-3z"/></svg>';
          links += `<a class="btn whatsapp-dispatch" href="${esc(qf.cvrp.driverDispatchWhatsAppUrl(result, k, { vehicleLabel: t('vehicleN', { k: k + 1 }) }))}" target="_blank" rel="noopener noreferrer">${shareIcon}<span>WhatsApp'tan Şoföre Gönder</span></a>`;
        }
      }
      const depotName = esc(inst.depot.label || t('depot'));
      const leg = (row) => (row.legKm === null ? '' : `<small class="num">${esc(t('tripLeg', { k: nf(row.legKm, 1), m: row.legMin === null ? '-' : fmtDuration(row.legMin) }))}</small>`);
      let steps = `<li><span class="seq depot">D</span><span class="what">${esc(t('tripDepart'))}<small>${depotName}</small></span><span class="eta">${clock ? esc(clock) : ''}</span></li>`;
      for (const row of rows.filter((x) => x.vehicle === k + 1)) {
        if (row.stopId === 0) {
          steps += `<li><span class="seq depot">D</span><span class="what">${esc(t('tripReturn'))}<small>${depotName}</small>${leg(row)}${row.stopId !== 0 && inst.hasWindows ? `<small>${row.waitMin ? 'Bekleme ' + nf(row.waitMin) + ' dk · ' : ''}Servis ${nf(row.serviceMin || 0)} dk${row.lateMin ? ' · GECİKME ' + nf(row.lateMin) + ' dk' : ''}</small>` : ''}</span><span class="eta">${esc(row.startMin != null ? clockPlus('00:00', row.startMin) : eta(row.cumMin))}</span></li>`;
        } else {
          // the circle carries the stop number of the map pin; the list order is the visit order
          steps += `<li><span class="seq b${k % 10}">${esc(row.stopId)}</span><span class="what">${esc(row.label)}<small>${esc(t('tipLoad', { d: nf(row.demand) }))}</small>${leg(row)}${row.stopId !== 0 && inst.hasWindows ? `<small>${row.waitMin ? 'Bekleme ' + nf(row.waitMin) + ' dk · ' : ''}Servis ${nf(row.serviceMin || 0)} dk${row.lateMin ? ' · GECİKME ' + nf(row.lateMin) + ' dk' : ''}</small>` : ''}</span><span class="eta">${esc(row.startMin != null ? clockPlus('00:00', row.startMin) : eta(row.cumMin))}</span></li>`;
        }
      }
      const dur = Number.isFinite(r.durationMin) ? fmtDuration(r.elapsedMin ?? r.durationMin) : '-';
      const sum = t('tripSum', { s: r.stops.length, k: nf(r.distance, 1), m: dur, l: nf(r.load), c: nf(inst.capacity) });
      return `<article class="driver"><header><i class="b${k % 10}"></i><b>${esc(t('vehicleN', { k: k + 1 }))}</b></header>
        <p class="trip-sum">${esc(sum)}</p>
        <ol class="trip-steps">${steps}</ol>
        ${links ? `<div class="btn-row">${links}</div>` : `<p class="hint">${esc(t('gmapsGeoOnly'))}</p>`}</article>`;
    })
    .join('');
}

/** The four big result cards an operations manager looks for first. */
function renderKpis(result) {
  const { baseline, optimized, instance } = result;
  const vehicleCount = optimized.routes.filter((r) => r.indices.length).length;
  const real = instance.geo && ['osrm', 'google', 'google-routes'].includes(instance.source);
  const kmLabel = !instance.geo ? t('kpiKmPlane') : real ? t('kpiKm') : t('kpiKmEst');
  const hasMin = Number.isFinite(optimized.durationMin) && Number.isFinite(baseline.durationMin);
  const longest = hasMin ? Math.max(0, ...optimized.routes.map((r) => num(r.elapsedMin ?? r.durationMin))) : NaN;
  const kmSaved = baseline.distance - optimized.distance;
  const minSaved = hasMin ? (baseline.elapsedMin ?? baseline.durationMin) - (optimized.elapsedMin ?? optimized.durationMin) : NaN;
  const pct = num(result.improvementPct);
  const minText = hasMin ? `${minSaved >= 0 ? '-' : '+'}${fmtDuration(Math.abs(minSaved))}` : '-';
  const fuelPerKm = (Math.max(0, num($('cvrpFuel').value, 12)) * Math.max(0, num($('cvrpPrice').value))) / 100;
  const driverPerMin = Math.max(0, num(instance.driverCostPerMin, qf.cvrp.DEFAULT_DRIVER_COST_PER_MIN ?? 9));
  const costOf = (plan) => {
    const fuel = (plan.fuelKm ?? plan.distance) * fuelPerKm;
    const driver = Number.isFinite(plan.durationMin) ? (plan.elapsedMin ?? plan.durationMin) * driverPerMin : 0;
    return { fuel, driver, total: fuel + driver };
  };
  const optCost = costOf(optimized);
  const baseCost = costOf(baseline);
  const kpi = (label, value, sub, cls = '') => `<div class="kpi ${cls}"><span>${esc(label)}</span><b>${esc(value)}</b><small>${esc(sub)}</small></div>`;
  let html = '';
  html += kpi(kmLabel, `${nf(optimized.distance, 1)} km`, t('kpiKmSub', { v: vehicleCount, s: instance.customers.length }));
  html += kpi(t('kpiTime'), hasMin ? fmtDuration(optimized.elapsedMin ?? optimized.durationMin) : '-', hasMin ? t('kpiTimeSub', { m: fmtDuration(longest) }) : '');
  html += kpi(
    t('kpiGain'),
    `${kmSaved >= 0 ? '' : '+'}${nf(kmSaved >= 0 ? kmSaved : -kmSaved, 1)} km`,
    t(pct >= 0 ? 'kpiGainSub' : 'kpiGainSubLonger', { m: minText, p: nf(Math.abs(pct), 1) }),
    kmSaved > 0 || minSaved > 0 ? 'good' : kmSaved < 0 && !(minSaved > 0) ? 'warn' : '',
  );
  html += kpi(t('kpiCost'), `${nf(optCost.total)} TL`, t('kpiCostSub', { f: nf(optCost.fuel), d: nf(optCost.driver), c: nf(baseCost.total) }), optCost.total < baseCost.total - 0.5 ? 'good' : '');
  $('cvrpKpis').innerHTML = html;
}

/** Legend under the fleet map: how many legs of the shown plan run in moderate / heavy traffic. */
function renderTrafficLegend(result) {
  const box = $('cvrpTrafficLegend');
  const plan = state.cvrpLayer === 'classic' ? result.baseline : result.optimized;
  let heavy = 0;
  let moderate = 0;
  for (const r of plan.routes) {
    for (const l of r.legs || []) {
      if (l.congestion === 'heavy') heavy++;
      else if (l.congestion === 'moderate') moderate++;
    }
  }
  const src = result.instance.trafficSource;
  const srcText = src === 'google-live' ? t('trafficSrcLive') : src === 'corridor-model' ? t('trafficSrcModel') : t('trafficSrcNone');
  box.innerHTML =
    `<span><i class="k-heavy"></i>${esc(t('legHeavy'))} <b>${nf(heavy)}</b></span>` +
    `<span><i class="k-moderate"></i>${esc(t('legModerate'))} <b>${nf(moderate)}</b></span>` +
    `<span>${esc(srcText)}</span>`;
}

function syncTrafficControls(setDeparture = false) {
  if (setDeparture) $('fleetDeparture').value = qf.traffic.TRAFFIC_PROFILES[state.cvrpTraffic].clock || '08:00';
  for (const btn of document.querySelectorAll('[data-cvrp-obj]')) btn.setAttribute('aria-pressed', String(btn.dataset.cvrpObj === state.cvrpObjective));
  for (const btn of document.querySelectorAll('[data-cvrp-traffic]')) btn.setAttribute('aria-pressed', String(btn.dataset.cvrpTraffic === state.cvrpTraffic));
}

function renderCvrp() {
  syncTrafficControls();
  for (const id of ['cvrpCsvDl', 'cvrpSheet']) $(id).disabled = !state.cvrp || state.cvrpDirty || !state.cvrp.result.validation.optimized.ok;
  for (const btn of document.querySelectorAll('[data-cvrp-layer]')) btn.setAttribute('aria-pressed', String(btn.dataset.cvrpLayer === state.cvrpLayer));
  if (!state.cvrp) {
    for (const id of ['cvrpKpis', 'cvrpMetrics', 'cvrpBase', 'cvrpOpt', 'cvrpRoutes', 'cvrpDrivers']) $(id).innerHTML = '';
    for (const id of ['cvrpBaseSum', 'cvrpOptSum', 'cvrpNote', 'cvrpSource', 'cvrpAttrib', 'cvrpTrafficLegend']) $(id).textContent = '';
    return;
  }
  const { result } = state.cvrp;
  const { baseline, optimized, baseline2opt, instance } = result;
  const money = qf.cvrp.cvrpSavings(result, {
    litersPer100Km: Math.max(0, num($('cvrpFuel').value, 12)),
    fuelPriceTry: Math.max(0, num($('cvrpPrice').value)),
    workingDaysPerYear: clampInt($('cvrpDays').value, 1, 366, 300),
    usdTry: Math.max(0.0001, num($('cvrpFx').value, 1)),
  });
  const better = result.improvementPct > 0;
  const vehicleWord = t('colVehicle').toLocaleLowerCase(locale());
  let html = '';
  html += metric(t('mKmClassic'), `${nf(baseline.distance, 1)} km`, `${baseline.vehiclesUsed} ${vehicleWord}`, 'warn');
  html += metric(t('mKmForge'), `${nf(optimized.distance, 1)} km`, `${optimized.vehiclesUsed} ${vehicleWord}`, 'good');
  html += metric(t('mImprove'), `${nf(result.improvementPct, 1)} %`, `${nf(money.kmSavedPerDay, 1)} km`, better ? 'good' : 'warn');
  if (Number.isFinite(optimized.durationMin)) {
    const minU = t('minUnit');
    const savedMin = num(result.savedMinutes);
    const savedTl = num(result.savedTl);
    html += metric(t('mTotalMin'), `${nf(optimized.durationMin)} ${minU}`, `${fmtDuration(optimized.durationMin)} | ${t('classic')} ${nf(baseline.durationMin)} ${minU}`, optimized.durationMin <= baseline.durationMin ? 'good' : 'warn');
    html += metric(t('mSavedMin'), `${savedMin > 0 ? '+' : ''}${nf(savedMin)} ${minU}`, t('mSavedMinSub', { d: nf(optimized.trafficDelayMin), n: nf(optimized.congestedLegs || 0) }), savedMin > 0 ? 'good' : savedMin < 0 ? 'warn' : '');
    html += metric(t('mTripCost'), `${nf(optimized.estimatedCostTl)} TL`, `${t('classic')} ${nf(baseline.estimatedCostTl)} TL | ${savedTl >= 0 ? '-' : '+'}${nf(Math.abs(savedTl))} TL`, savedTl > 0 ? 'good' : savedTl < 0 ? 'warn' : '');
    html += metric(t('mObjective'), t(`obj_${instance.optimizeBy}`), t(`tr_${instance.trafficProfile}`) + (instance.departureClock ? ` ${instance.departureClock}` : ''));
  }
  html += metric(t('mKm2opt'), `${nf(baseline2opt.distance, 1)} km`);
  html += metric(t('mRoadSource'), providerName(instance.source), t(instance.symmetric ? 'symmetricYes' : 'symmetricNo'));
  html += metric(t('mYearKm'), `${nf(money.yearlyKm)} km`);
  html += metric(t('mYearL'), `${nf(money.yearlyLiters)} L`);
  html += metric(t('mYearTry'), `${nf(money.yearlyTry)} TL`, '', better ? 'good' : '');
  html += metric(t('mYearUsd'), `${nf(money.yearlyUsd)} USD`);
  $('cvrpMetrics').innerHTML = html;
  renderKpis(result);
  if (!result.validation.optimized.ok) showError('cvrp', 'Plan uygulanabilir değil: ' + result.validation.optimized.errors.join(' · ') + '. Araç, kapasite veya zaman pencerelerini düzenleyin.');
  $('cvrpBase').innerHTML = mapSvg(instance, baseline, t('cvrpClassicTitle'));
  $('cvrpOpt').innerHTML = mapSvg(instance, optimized, t('cvrpForgeTitle'));
  $('cvrpBaseSum').textContent = `${nf(baseline.distance, 1)} km`;
  $('cvrpOptSum').textContent = `${nf(optimized.distance, 1)} km`;
  const geomNote = state.cvrp.geometries ? ` | ${t('geometryWord')}: ${providerName(state.cvrp.geometries.provider || 'straight')}` : '';
  $('cvrpSource').textContent = `| ${providerName(instance.source)}${geomNote}`;
  const tiles = !isFile && instance.geo;
  $('cvrpAttrib').textContent = instance.geo ? `${tiles ? t('osmAttrib') : t('vectorBase')}` : t('planeBase');
  renderTrafficLegend(result);
  if (fleetMap) {
    fleetMap.setTiles(tiles);
    fleetMap.setData(mapData(result), !state.cvrpFit);
    state.cvrpFit = false;
  }
  renderDrivers(result);
  const showMin = Number.isFinite(optimized.durationMin);
  const rowsOf = (plan, name) =>
    plan.routes
      .map(
        (r, i) => `<tr><td>${esc(name)}</td><td class="num">${i + 1}</td><td class="num r">${r.stops.length}</td>
          <td class="num r">${nf(r.load)} / ${nf(instance.capacity)}</td><td class="num r">${nf(r.distance, 1)}</td>${showMin ? `<td class="num r">${nf(r.durationMin)}</td>` : ''}
          <td class="num">${esc(r.stops.join(' - '))}</td></tr>`,
      )
      .join('');
  $('cvrpRoutes').innerHTML =
    `<thead><tr><th>${esc(t('colMethod'))}</th><th>${esc(t('colVehicle'))}</th><th class="r">${esc(t('colStops'))}</th>
      <th class="r">${esc(t('colLoad'))}</th><th class="r">${esc(t('colKm'))}</th>${showMin ? `<th class="r">${esc(t('colMin'))}</th>` : ''}<th>${esc(t('colRoute'))}</th></tr></thead>
     <tbody>${rowsOf(baseline, t('classic'))}${rowsOf(optimized, 'QuboForge')}</tbody>`;
  const v = result.validation.optimized;
  $('cvrpNote').textContent = t('cvrpNote', {
    c: nf(instance.capacity),
    d: nf(instance.totalDemand),
    v: result.qubo.variables,
    a: result.qubo.assignmentConflicts,
    m: result.qubo.capacityRepairMoves,
    mi: v.missing,
    re: v.repeated,
    cv: v.capacityViolations,
  });
}

// ---------------------------------------------------------- shift rostering

function rosterInput() {
  const preset = qf.shiftRostering.ROSTER_PRESETS.factory_3shift;
  const row = (prefix) => ['M', 'E', 'N'].map((s) => clampInt($(`${prefix}${s}`).value, 0, 14, 0));
  const wd = row('rosWd');
  const sa = row('rosSa');
  const su = row('rosSu');
  return {
    ...preset,
    minRestHours: clampInt($('rosRest').value, 0, 16, 11),
    demand: [wd, wd, wd, wd, wd, sa, su],
  };
}

function runRoster() {
  showError('roster', null);
  state.roster = null;
  try {
    const result = qf.shiftRostering.solveRoster(rosterInput(), {
      seed: clampInt($('rosSeed').value, 1, 999999, 1),
      sb: { steps: 400, nTrajectories: 16 },
      decodeTop: 6,
    });
    state.roster = { result };
  } catch (err) {
    showError('roster', String(err.message || err));
  }
  renderRoster();
}

function rosterTable(result, plan) {
  const days = t('dayNames').split(',');
  const letters = { 0: t('shiftLetterM'), 1: t('shiftLetterE'), 2: t('shiftLetterN') };
  const head = `<thead><tr><th>${esc(t('colEmployee'))}</th>${days.map((d) => `<th class="c">${esc(d)}</th>`).join('')}<th class="r">${esc(t('colShifts'))}</th></tr></thead>`;
  const body = result.problem.employees
    .map((e, i) => {
      const cells = plan.grid[i]
        .map((s) => (s < 0 ? '<td class="c off">-</td>' : `<td class="c sh${s}">${esc(letters[s] ?? s)}</td>`))
        .join('');
      return `<tr><td>${esc(e.name)}</td>${cells}<td class="num r">${plan.loads[i]}</td></tr>`;
    })
    .join('');
  return `<div class="table-wrap"><table class="data roster">${head}<tbody>${body}</tbody></table></div>`;
}

function renderRoster() {
  if (!state.roster) {
    $('rosterMetrics').innerHTML = '';
    $('rosterBase').innerHTML = '';
    $('rosterOpt').innerHTML = '';
    $('rosterBaseSum').textContent = '';
    $('rosterOptSum').textContent = '';
    $('rosterNote').textContent = '';
    return;
  }
  const { result } = state.roster;
  const b = result.baseline;
  const o = result.optimized;
  let html = '';
  html += metric(t('mRosShort'), `${nf(b.shortfall)} / ${nf(o.shortfall)}`, t('classicVsForge'), o.shortfall <= b.shortfall ? 'good' : 'warn');
  html += metric(t('mRosHard'), `${nf(b.hardViolations)} / ${nf(o.hardViolations)}`, t('classicVsForge'), o.hardViolations === 0 ? 'good' : 'warn');
  html += metric(t('mRosSpread'), `${nf(b.loadSpread)} / ${nf(o.loadSpread)}`, t('shiftsUnit'), o.loadSpread <= b.loadSpread ? 'good' : '');
  html += metric(t('mRosStd'), `${nf(b.loadStd, 2)} / ${nf(o.loadStd, 2)}`);
  html += metric(t('mRosAvoid'), `${nf(b.avoided)} / ${nf(o.avoided)}`);
  html += metric(t('mRosCost'), `${nf(b.cost)} / ${nf(o.cost)}`, '', o.cost <= b.cost ? 'good' : 'warn');
  html += metric(t('mVars'), nf(result.qubo.variables), `dSB ${nf(result.qubo.solverMs)} ms`);
  html += metric(t('mTime'), `${nf(result.timing.totalMs)} ms`);
  $('rosterMetrics').innerHTML = html;
  $('rosterBase').innerHTML = rosterTable(result, b);
  $('rosterOpt').innerHTML = rosterTable(result, o);
  $('rosterBaseSum').textContent = `${t('mRosCost')} ${nf(b.cost)}`;
  $('rosterOptSum').textContent = `${t('mRosCost')} ${nf(o.cost)}`;
  const v = result.validation.optimized;
  $('rosterNote').textContent = t('rosterNote', {
    r: result.problem.minRestHours,
    d: nf(result.problem.totalDemand),
    s: v.shortfall,
    o: v.overstaff,
    x: v.doubleShifts,
    q: v.restViolations,
    u: v.unavailable,
    raw: result.qubo.rawHardViolations,
  });
}

// ------------------------------------------------------------- 3D loading

const boxLabel = (b) => (state.lang === 'en' && b.labelEn ? b.labelEn : b.label);

function renderLoadBoxes() {
  const preset = qf.binPacking3d.LOAD_PRESETS.container_20ft;
  const box = $('loadBoxes');
  const current = {};
  for (const input of box.querySelectorAll('input[data-box]')) current[input.dataset.box] = input.value;
  box.innerHTML = preset.boxes
    .map((b) => `<label class="box-row"><span class="box-name"><b>${esc(b.id)}</b> ${esc(boxLabel(b))}<small class="num">${b.l} x ${b.w} x ${b.h} mm, ${b.weight} kg</small></span><input type="number" min="0" max="60" step="1" inputmode="numeric" data-box="${esc(b.id)}" value="${esc(current[b.id] ?? b.qty)}" aria-label="${esc(t('colQty'))} ${esc(b.id)}"></label>`)
    .join('');
}

function runLoad() {
  showError('load', null);
  state.load = null;
  try {
    const preset = qf.binPacking3d.LOAD_PRESETS.container_20ft;
    const qty = {};
    for (const input of $('loadBoxes').querySelectorAll('input[data-box]')) qty[input.dataset.box] = clampInt(input.value, 0, 60, 0);
    const input = {
      container: { l: num($('loadL').value), w: num($('loadW').value), h: num($('loadH').value), maxWeight: num($('loadKg').value) },
      minSupport: Math.min(1, Math.max(0, num($('loadSupport').value, 75) / 100)),
      boxes: preset.boxes.map((b) => ({ ...b, qty: qty[b.id] ?? b.qty })),
    };
    const total = input.boxes.reduce((a, b) => a + b.qty, 0);
    if (total > 150) throw new Error(state.lang === 'tr' ? 'tarayıcı demosu en fazla 150 koli yükler' : 'the browser demo is limited to 150 boxes');
    const result = qf.binPacking3d.solveLoad3d(input, { seed: 1, randomRuns: 6, sb: { steps: 400, nTrajectories: 24 } });
    state.load = { result, boxes: input.boxes };
  } catch (err) {
    showError('load', String(err.message || err));
  }
  renderLoad();
}

function isoSvg(container, cont, index) {
  const cs = Math.cos(Math.PI / 6);
  const P = (x, y, z) => [(x - y) * cs, (x + y) * 0.5 - z];
  const corners = [];
  for (const x of [0, container.l]) for (const y of [0, container.w]) for (const z of [0, container.h]) corners.push(P(x, y, z));
  const xs = corners.map((c) => c[0]);
  const ys = corners.map((c) => c[1]);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const w = Math.max(...xs) - minX;
  const h = Math.max(...ys) - minY;
  const pad = 0.03 * Math.max(w, h);
  const pt = (x, y, z) => P(x, y, z).map((v) => r2(v)).join(',');
  const poly = (pts, cls) => `<polygon class="${cls}" points="${pts.map((p) => pt(...p)).join(' ')}" />`;
  const L = container.l;
  const W = container.w;
  const H = container.h;
  let out = `<figure class="crate"><svg viewBox="${r2(minX - pad)} ${r2(minY - pad)} ${r2(w + 2 * pad)} ${r2(h + 2 * pad)}" role="img" aria-label="${esc(t('containerUnit'))} ${index + 1}">`;
  out += poly([[0, 0, 0], [L, 0, 0], [L, W, 0], [0, W, 0]], 'floor');
  out += poly([[0, 0, 0], [L, 0, 0], [L, 0, H], [0, 0, H]], 'wall');
  out += poly([[0, 0, 0], [0, W, 0], [0, W, H], [0, 0, H]], 'wall');
  const boxes = cont.boxes.slice().sort((a, b) => a.x + a.y + a.z - (b.x + b.y + b.z));
  for (const b of boxes) {
    const x1 = b.x + b.dx;
    const y1 = b.y + b.dy;
    const z1 = b.z + b.dz;
    const c = `t${b.type % 10}`;
    out += `<g class="box">`;
    out += poly([[x1, b.y, b.z], [x1, y1, b.z], [x1, y1, z1], [x1, b.y, z1]], `${c} face-x`);
    out += poly([[b.x, y1, b.z], [x1, y1, b.z], [x1, y1, z1], [b.x, y1, z1]], `${c} face-y`);
    out += poly([[b.x, b.y, z1], [x1, b.y, z1], [x1, y1, z1], [b.x, y1, z1]], `${c} face-z`);
    out += '</g>';
  }
  out += `<polyline class="edge" points="${[[L, 0, H], [L, W, H], [0, W, H]].map((p) => pt(...p)).join(' ')}" />`;
  out += `<polyline class="edge" points="${[[L, W, 0], [L, W, H]].map((p) => pt(...p)).join(' ')}" />`;
  out += `</svg><figcaption><span>#${index + 1}</span><span>${esc(t('fill'))} ${nf(cont.fillPct, 1)} %</span><span>${nf(cont.weight)} kg</span></figcaption></figure>`;
  return out;
}

function renderLoad() {
  if (!state.load) {
    for (const id of ['loadMetrics', 'loadBase', 'loadOpt', 'loadLegend']) $(id).innerHTML = '';
    for (const id of ['loadBaseSum', 'loadOptSum', 'loadNote']) $(id).textContent = '';
    return;
  }
  const { result, boxes } = state.load;
  const b = result.baseline;
  const o = result.optimized;
  const saved = b.containerCount - o.containerCount;
  const price = Math.max(0, num($('loadPrice').value));
  const vb = result.validation.baseline;
  const vo = result.validation.optimized;
  let html = '';
  html += metric(t('mLoadClassic'), nf(b.containerCount), `${t('fill')} ${nf(b.fillPct, 1)} %`, 'warn');
  html += metric(t('mLoadForge'), nf(o.containerCount), `${t('fill')} ${nf(o.fillPct, 1)} %`, 'good');
  html += metric(t('mLoadSaved'), nf(saved), `${nf(saved * price)} USD`, saved > 0 ? 'good' : '');
  html += metric(t('mLoadLower'), nf(result.problem.lowerBoundContainers));
  html += metric(t('mLoadIntersect'), `${nf(vb.intersections)} / ${nf(vo.intersections)}`, t('classicVsForge'), vo.intersections === 0 ? 'good' : 'warn');
  html += metric(t('mLoadSupport'), `${nf(vo.unsupported)}`, `${nf(100 * result.problem.minSupport)} % ${t('minSupportShort')}`, vo.unsupported === 0 ? 'good' : 'warn');
  html += metric(t('mLoadWeight'), `${nf(o.maxWeight)} kg`, `${nf(result.problem.container.maxWeight)} kg`);
  html += metric(t('mTime'), `${nf(result.timing.totalMs)} ms`, `dSB ${nf(result.qubo.solverMs)} ms`);
  $('loadMetrics').innerHTML = html;
  const C = result.problem.container;
  $('loadBase').innerHTML = b.containers.map((c, i) => isoSvg(C, c, i)).join('');
  $('loadOpt').innerHTML = o.containers.map((c, i) => isoSvg(C, c, i)).join('');
  $('loadBaseSum').textContent = `${nf(b.containerCount)} ${t('containerUnit')} | ${nf(b.fillPct, 1)} %`;
  $('loadOptSum').textContent = `${nf(o.containerCount)} ${t('containerUnit')} | ${nf(o.fillPct, 1)} %`;
  $('loadLegend').innerHTML = boxes
    .filter((x) => x.qty > 0)
    .map((x, i) => `<span><i class="b${i % 10}"></i>${esc(x.id)} ${esc(boxLabel(x))} <span class="num">${x.qty}</span></span>`)
    .join('');
  $('loadNote').textContent = t('loadNote', {
    v: result.qubo.variables,
    s: result.qubo.selected,
    r: result.qubo.repairedBoxes,
    i: vo.intersections,
    b: vo.outOfBounds,
    u: vo.unsupported,
    w: vo.overweight,
    m: vo.missing,
    x: vo.extra,
    src: t(o.source === 'qubo' ? 'srcQubo' : 'srcHeur'),
  });
}

// ------------------------------------------------------------------ energy

function energyInput() {
  const preset = qf.energyArbitrage.ENERGY_PRESETS.factory_ges;
  const scale = Math.max(0, num($('enPv').value, preset.pvPeakKw)) / preset.pvPeakKw;
  const tariff = preset.tariff.map((b, i) => ({ ...b, price: Math.max(0, num($(`enT${i + 1}`).value, b.price)) }));
  const capacity = Math.max(0, num($('enCap').value, preset.battery.capacity));
  return {
    ...preset,
    pv: preset.pv.map((v) => Math.round(v * scale)),
    tariff,
    exportPrice: Math.max(0, num($('enExp').value, preset.exportPrice)),
    battery: {
      ...preset.battery,
      capacity,
      power: Math.max(0, num($('enPow').value, preset.battery.power)),
      initial: Math.min(capacity, 0.2 * capacity),
      min: Math.min(capacity, 0.1 * capacity),
    },
  };
}

function runEnergy() {
  showError('energy', null);
  state.energy = null;
  try {
    const result = qf.energyArbitrage.solveEnergy(energyInput(), { seed: 1, sb: { steps: 500, nTrajectories: 24 }, decodeTop: 4 });
    state.energy = { result };
  } catch (err) {
    showError('energy', String(err.message || err));
  }
  renderEnergy();
}

function energyChart(result) {
  const W = 720;
  const H = 280;
  const pad = { l: 48, r: 48, t: 14, b: 30 };
  const pw = W - pad.l - pad.r;
  const ph = H - pad.t - pad.b;
  const hours = result.problem.hours;
  const base = result.baseline.hourly;
  const opt = result.optimized.hourly;
  let lo = 0;
  let hi = 1;
  for (const row of [...base, ...opt]) {
    lo = Math.min(lo, row.grid);
    hi = Math.max(hi, row.grid, row.pv, row.load);
  }
  const x = (h) => pad.l + (h / hours) * pw;
  const y = (v) => pad.t + (1 - (v - lo) / (hi - lo)) * ph;
  const cap = Math.max(1, result.problem.battery.capacity);
  const ys = (soc) => pad.t + (1 - soc / cap) * ph;
  let out = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(t('chartEnergyDay'))}">`;
  for (let h = 0; h < hours; h++) {
    out += `<rect class="band band${result.problem.band[h]}" x="${r2(x(h))}" y="${pad.t}" width="${r2(pw / hours)}" height="${ph}" />`;
  }
  out += `<line class="axis" x1="${pad.l}" y1="${r2(y(0))}" x2="${pad.l + pw}" y2="${r2(y(0))}" />`;
  const pvPts = [`${r2(x(0))},${r2(y(0))}`];
  opt.forEach((row, h) => pvPts.push(`${r2(x(h + 0.5))},${r2(y(row.pv))}`));
  pvPts.push(`${r2(x(hours))},${r2(y(0))}`);
  out += `<polygon class="pv-area" points="${pvPts.join(' ')}" />`;
  const line = (rows, key, cls, scale = y) => `<polyline class="${cls}" points="${rows.map((row, h) => `${r2(x(h + 0.5))},${r2(scale(row[key]))}`).join(' ')}" />`;
  out += line(base, 'grid', 'grid-base');
  out += line(opt, 'grid', 'grid-opt');
  out += line(opt, 'soc', 'soc-line', ys);
  for (const h of [0, 6, 12, 17, 22, 24]) {
    out += `<text class="tick" x="${r2(x(h))}" y="${H - 10}" text-anchor="middle">${String(h).padStart(2, '0')}:00</text>`;
  }
  out += `<text class="tick" x="${pad.l - 6}" y="${r2(y(hi))}" text-anchor="end" dominant-baseline="central">${nf(hi)}</text>`;
  out += `<text class="tick" x="${pad.l - 6}" y="${r2(y(0))}" text-anchor="end" dominant-baseline="central">0</text>`;
  if (lo < 0) out += `<text class="tick" x="${pad.l - 6}" y="${r2(y(lo))}" text-anchor="end" dominant-baseline="central">${nf(lo)}</text>`;
  out += `<text class="tick" x="${pad.l + pw + 6}" y="${pad.t}" dominant-baseline="central">${nf(cap)}</text>`;
  out += `<text class="tick" x="${pad.l + pw + 6}" y="${pad.t + ph}" dominant-baseline="central">0</text>`;
  out += `<text class="tick" x="${pad.l - 6}" y="${pad.t - 4}" text-anchor="end">kW</text>`;
  out += `<text class="tick" x="${pad.l + pw + 6}" y="${pad.t - 4}">kWh</text>`;
  out += '</svg>';
  return out;
}

function renderEnergy() {
  if (!state.energy) {
    for (const id of ['energyMetrics', 'energyChart', 'energyJobs', 'energyLegend']) $(id).innerHTML = '';
    $('energyNote').textContent = '';
    return;
  }
  const { result } = state.energy;
  const b = result.baseline;
  const o = result.optimized;
  const days = clampInt($('enDays').value, 1, 366, 300);
  const fx = Math.max(0.0001, num($('enFx').value, 45));
  const better = result.saving > 0;
  let html = '';
  html += metric(t('mEnBase'), `${nf(b.cost)} TL`, t('perDay'), 'warn');
  html += metric(t('mEnOpt'), `${nf(o.cost)} TL`, t('perDay'), 'good');
  html += metric(t('mEnSaving'), `${nf(result.saving)} TL`, `${nf(result.savingPct, 1)} %`, better ? 'good' : '');
  html += metric(t('mEnYear'), `${nf(result.saving * days)} TL`, `${nf((result.saving * days) / fx)} USD`, better ? 'good' : '');
  html += metric(t('mEnPeak'), `${nf(b.peakKw)} / ${nf(o.peakKw)} kW`, t('classicVsForge'));
  html += metric(t('mEnSelf'), `${nf(b.selfConsumptionPct, 1)} / ${nf(o.selfConsumptionPct, 1)} %`, t('classicVsForge'));
  html += metric(t('mEnQubo'), `${nf(result.quboDecoded.cost)} TL`, t('beforeLocal'));
  html += metric(t('mTime'), `${nf(result.timing.totalMs)} ms`, `dSB ${nf(result.qubo.solverMs)} ms`);
  $('energyMetrics').innerHTML = html;
  $('energyChart').innerHTML = energyChart(result);
  $('energyLegend').innerHTML =
    `<span class="k-amber"><i></i><span>${esc(t('legGridBase'))}</span></span>` +
    `<span class="k-accent"><i></i><span>${esc(t('legGridOpt'))}</span></span>` +
    `<span class="k-pv"><i></i><span>${esc(t('legPv'))}</span></span>` +
    `<span class="k-muted"><i></i><span>${esc(t('legSoc'))}</span></span>`;
  const hh = (h) => `${String(h).padStart(2, '0')}:00`;
  const rows = result.problem.jobs
    .map((job, j) => {
      const sb = b.schedule.starts[j];
      const so = o.schedule.starts[j];
      const name = state.lang === 'en' ? job.labelEn : job.label;
      return `<tr><td>${esc(job.id)} ${esc(name)}</td><td class="num r">${nf(job.power)} kW</td><td class="num r">${job.duration} h</td><td class="num">${hh(job.earliest)} - ${hh(job.latest)}</td><td class="num">${hh(sb)}</td><td class="num">${hh(so)}</td></tr>`;
    })
    .join('');
  $('energyJobs').innerHTML = `<thead><tr><th>${esc(t('colBatch'))}</th><th class="r">${esc(t('colPower'))}</th><th class="r">${esc(t('colDuration'))}</th><th>${esc(t('colWindow'))}</th><th>${esc(t('classic'))}</th><th>QuboForge</th></tr></thead><tbody>${rows}</tbody>`;
  const v = result.validation.optimized;
  $('energyNote').textContent = t('energyNote', {
    v: result.qubo.variables,
    c: result.quboDecoded.conflicts,
    m: result.quboDecoded.localSearchMoves,
    ref: nf(result.reference.cost),
    s: v.socViolations,
    j: v.badStarts,
    src: t(o.source === 'qubo' ? 'srcQubo' : 'srcHeur'),
  });
}

// ------------------------------------------------------------------- ZNE

function runZne() {
  showError('zne', null);
  state.zne = null;
  try {
    const n = clampInt($('zneN').value, 4, 8, 6);
    const seed = clampInt($('zneSeed').value, 1, 999999, 3);
    const graph = qf.randomRegularGraph(n % 2 ? n + 1 : n, 3, seed);
    const ising = qf.maxCutToIsing(graph);
    const result = qf.noise.zneQaoa(ising, {
      p: clampInt($('zneP').value, 1, 2, 1),
      seed,
      p1: Math.min(0.2, Math.max(0, num($('zneP1').value, 0.1) / 100)),
      p2: Math.min(0.3, Math.max(0, num($('zneP2').value, 1) / 100)),
      readout: Math.min(0.2, Math.max(0, num($('zneRo').value, 0) / 100)),
      maxEvals: 1200,
    });
    state.zne = { result, graph };
  } catch (err) {
    showError('zne', String(err.message || err));
  }
  renderZne();
}

function zneChart(result) {
  const W = 640;
  const H = 300;
  const pad = { l: 56, r: 20, t: 16, b: 34 };
  const pw = W - pad.l - pad.r;
  const ph = H - pad.t - pad.b;
  const cut = (e) => -e;
  const values = result.noisy.map((r) => cut(r.expectation));
  const zR = cut(result.zne.richardson);
  const zL = cut(result.zne.linear);
  const ideal = cut(result.ideal);
  const sMax = Math.max(...result.scales) + 0.5;
  const poly = (s) => {
    let e = 0;
    for (let k = 0; k < result.scales.length; k++) {
      let w = 1;
      for (let j = 0; j < result.scales.length; j++) if (j !== k) w *= (s - result.scales[j]) / (result.scales[k] - result.scales[j]);
      e += w * values[k];
    }
    return e;
  };
  const curve = [];
  for (let k = 0; k <= 60; k++) curve.push([(k / 60) * Math.max(...result.scales), 0]);
  curve.forEach((c) => (c[1] = poly(c[0])));
  let lo = Math.min(...values, zR, zL, ideal, ...curve.map((c) => c[1]));
  let hi = Math.max(...values, zR, zL, ideal, ...curve.map((c) => c[1]));
  const m = (hi - lo || 1) * 0.12;
  lo -= m;
  hi += m;
  const x = (s) => pad.l + (s / sMax) * pw;
  const y = (v) => pad.t + (1 - (v - lo) / (hi - lo)) * ph;
  const slope = result.scales.length > 1 ? (values[values.length - 1] - values[0]) / (result.scales[result.scales.length - 1] - result.scales[0]) : 0;
  const linAt = (s) => zL + ((values.reduce((a, b) => a + b, 0) / values.length - zL) / (result.scales.reduce((a, b) => a + b, 0) / result.scales.length)) * s;
  let out = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(t('zneChartTitle'))}">`;
  out += `<line class="axis" x1="${pad.l}" y1="${pad.t + ph}" x2="${pad.l + pw}" y2="${pad.t + ph}" />`;
  out += `<line class="axis" x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${pad.t + ph}" />`;
  out += `<line class="ideal-line" x1="${pad.l}" y1="${r2(y(ideal))}" x2="${pad.l + pw}" y2="${r2(y(ideal))}" />`;
  out += `<polyline class="zne-fit" points="${curve.map(([s, v]) => `${r2(x(s))},${r2(y(v))}`).join(' ')}" />`;
  out += `<line class="zne-lin" x1="${r2(x(0))}" y1="${r2(y(linAt(0)))}" x2="${r2(x(Math.max(...result.scales)))}" y2="${r2(y(linAt(Math.max(...result.scales))))}" />`;
  result.scales.forEach((s, k) => {
    out += `<circle class="zne-point" cx="${r2(x(s))}" cy="${r2(y(values[k]))}" r="5" />`;
    out += `<text class="tick" x="${r2(x(s))}" y="${H - 12}" text-anchor="middle">&#955; = ${s}</text>`;
  });
  const d = 6;
  out += `<polygon class="zne-est" points="${r2(x(0))},${r2(y(zR) - d)} ${r2(x(0) + d)},${r2(y(zR))} ${r2(x(0))},${r2(y(zR) + d)} ${r2(x(0) - d)},${r2(y(zR))}" />`;
  out += `<text class="tick" x="${r2(x(0))}" y="${H - 12}" text-anchor="middle">0</text>`;
  for (const v of [lo + m, hi - m]) out += `<text class="tick" x="${pad.l - 6}" y="${r2(y(v))}" text-anchor="end" dominant-baseline="central">${nf(v, 2)}</text>`;
  out += `<text class="tick" x="${pad.l + pw}" y="${pad.t + 4}" text-anchor="end">${esc(t('slope'))} ${nf(slope, 3)}</text>`;
  out += '</svg>';
  return out;
}

function renderZne() {
  if (!state.zne) {
    for (const id of ['zneMetrics', 'zneChart', 'zneTable', 'zneLegend']) $(id).innerHTML = '';
    $('zneNote').textContent = '';
    return;
  }
  const { result, graph } = state.zne;
  const e = result.errors;
  const gain = e.richardson > 0 ? e.unmitigated / e.richardson : Infinity;
  let html = '';
  html += metric(t('mZneIdeal'), nf(-result.ideal, 4), t('expectedCut'), 'good');
  html += metric(t('mZneNoisy'), nf(-result.noisy[0].expectation, 4), `${t('errorWord')} ${nf(e.unmitigated, 4)}`, 'warn');
  html += metric(t('mZneRich'), nf(-result.zne.richardson, 4), `${t('errorWord')} ${nf(e.richardson, 4)}`, e.richardson < e.unmitigated ? 'good' : 'warn');
  html += metric(t('mZneLin'), nf(-result.zne.linear, 4), `${t('errorWord')} ${nf(e.linear, 4)}`);
  html += metric(t('mZneGain'), Number.isFinite(gain) ? `${nf(gain, 1)} x` : '-', t('zneGainSub'), gain > 1 ? 'good' : '');
  html += metric(t('mZneOpt'), nf(-result.groundEnergy), `${graph.edges.length} ${t('edges')}`);
  html += metric(t('mZneGates'), nf(result.noisy[0].gates), `${nf(result.noisy[0].twoQubitGates)} CX`);
  html += metric(t('mTime'), `${nf(result.elapsedMs)} ms`);
  $('zneMetrics').innerHTML = html;
  $('zneChart').innerHTML = zneChart(result);
  $('zneLegend').innerHTML =
    `<span class="k-amber"><i></i><span>${esc(t('legNoisy'))}</span></span>` +
    `<span class="k-accent"><i></i><span>${esc(t('legRich'))}</span></span>` +
    `<span class="k-muted"><i></i><span>${esc(t('legLin'))}</span></span>` +
    `<span class="k-ideal"><i></i><span>${esc(t('legIdeal'))}</span></span>`;
  const rows = result.noisy
    .map((r) => `<tr><td class="num">&#955; = ${r.scale}</td><td class="num r">${nf(r.gates)}</td><td class="num r">${nf(r.twoQubitGates)}</td><td class="num r">${nf(-r.expectation, 4)}</td><td class="num r">${nf(Math.abs(r.expectation - result.ideal), 4)}</td></tr>`)
    .join('');
  $('zneTable').innerHTML = `<thead><tr><th>${esc(t('colScale'))}</th><th class="r">${esc(t('colGates'))}</th><th class="r">CX</th><th class="r">${esc(t('expectedCut'))}</th><th class="r">${esc(t('errorWord'))}</th></tr></thead><tbody>${rows}</tbody>`;
  $('zneNote').textContent = t('zneNote', {
    n: result.numQubits,
    p: result.p,
    p1: nf(100 * result.noise.p1, 2),
    p2: nf(100 * result.noise.p2, 2),
    ro: nf(100 * result.noise.readout, 2),
    mixed: nf(-result.mixed, 3),
  });
}

// ---------------------------------------------------------------- benchmark

async function loadBench() {
  state.benchRequested = true;
  renderBench();
  const embedded = window.QUBOFORGE_BENCH && typeof window.QUBOFORGE_BENCH === 'object' ? window.QUBOFORGE_BENCH : null;
  if (isFile) {
    state.bench = embedded ? { available: true, results: embedded } : { available: false };
    renderBench();
    return;
  }
  try {
    const response = await fetch('/api/benchmarks', { headers: { Accept: 'application/json' } });
    state.bench = await response.json();
  } catch {
    state.bench = embedded ? { available: true, results: embedded } : { available: false };
  }
  renderBench();
}

function dataTable(caption, cols, rows, bestIndex = -1) {
  const head = cols.map((c) => `<th class="${c.num ? 'r' : ''}">${esc(c.label)}</th>`).join('');
  const body = rows
    .map((row, i) => {
      const cells = cols
        .map((c) => {
          const raw = row[c.key];
          const text = raw === null || raw === undefined ? '-' : c.fmt ? c.fmt(raw) : String(raw);
          return `<td class="${c.num ? 'num r' : ''}">${esc(text)}</td>`;
        })
        .join('');
      return `<tr class="${i === bestIndex ? 'best' : ''}">${cells}</tr>`;
    })
    .join('');
  return `<div class="table-wrap"><table class="data"><caption>${esc(caption)}</caption><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function argBest(rows, key, direction) {
  let best = -1;
  rows.forEach((row, i) => {
    if (typeof row[key] !== 'number') return;
    if (best < 0 || (direction > 0 ? row[key] > rows[best][key] : row[key] < rows[best][key])) best = i;
  });
  return best;
}

function renderBench() {
  const box = $('benchBody');
  if (!state.benchRequested) return;
  if (!state.bench) {
    box.innerHTML = `<p class="note">${esc(t('benchLoading'))}</p>`;
    return;
  }
  if (!state.bench.available) {
    box.innerHTML = `<p class="note">${esc(t('benchMissing'))}</p><p class="cmd">npm run bench</p>`;
    return;
  }
  const R = state.bench.results;
  const yesNo = (v) => t(v ? 'yes' : 'no');
  const ms = (v) => nf(v, 1);
  let html = '';
  if (R.meta) {
    html += `<p class="bench-meta">${esc(
      t('benchMeta', { date: R.meta.generatedAt, node: R.meta.node, platform: R.meta.platform, arch: R.meta.arch, cpu: R.meta.cpu }),
    )}</p>`;
  }
  for (const block of R.maxcut || []) {
    html += dataTable(
      t('benchMaxcut', { n: block.n, e: block.edges, s: block.seed }),
      [
        { key: 'solver', label: t('colSolver') },
        { key: 'cut', label: t('colCut'), num: true, fmt: (v) => nf(v) },
        { key: 'gapPct', label: t('colGap'), num: true, fmt: (v) => nf(v, 2) },
        { key: 'ms', label: t('colMs'), num: true, fmt: ms },
      ],
      block.rows,
      argBest(block.rows, 'cut', 1),
    );
  }
  for (const block of R.qaoa || []) {
    html += dataTable(
      t('benchQaoa', { n: block.n, e: block.edges, o: block.optimumCut }),
      [
        { key: 'solver', label: t('colSolver') },
        { key: 'cut', label: t('colCut'), num: true, fmt: (v) => nf(v, 3) },
        { key: 'ratio', label: t('colRatio'), num: true, fmt: (v) => nf(v, 4) },
        { key: 'pOptimal', label: t('colPopt'), num: true, fmt: (v) => nf(v, 4) },
        { key: 'ms', label: t('colMs'), num: true, fmt: ms },
      ],
      block.rows,
      argBest(block.rows, 'ratio', 1),
    );
  }
  const cuttingBlocks = Array.isArray(R.cutting) ? R.cutting : R.cutting ? [R.cutting] : [];
  for (const block of cuttingBlocks) {
    const s = block.scenario;
    html += dataTable(
      t('benchCut', { name: s.name, p: s.parts, w: s.sheet.w, h: s.sheet.h, lb: s.lowerBoundSheets }),
      [
        { key: 'method', label: t('colMethod') },
        { key: 'sheets', label: t('colSheets'), num: true, fmt: (v) => nf(v) },
        { key: 'wastePct', label: t('colWaste'), num: true, fmt: (v) => nf(v, 2) },
        { key: 'valid', label: t('colValid'), fmt: yesNo },
        { key: 'ms', label: t('colMs'), num: true, fmt: ms },
      ],
      block.rows,
      argBest(block.rows, 'sheets', -1),
    );
  }
  if (R.cvrp) {
    const s = R.cvrp.scenario;
    html += dataTable(
      t('benchCvrp', { c: s.customers, k: s.vehicles, cap: s.capacity }),
      [
        { key: 'method', label: t('colMethod') },
        { key: 'distanceKm', label: t('colDist'), num: true, fmt: (v) => nf(v, 2) },
        { key: 'vehicles', label: t('colVeh'), num: true, fmt: (v) => nf(v) },
        { key: 'improvementPct', label: t('colImp'), num: true, fmt: (v) => nf(v, 2) },
        { key: 'valid', label: t('colValid'), fmt: yesNo },
        { key: 'ms', label: t('colMs'), num: true, fmt: ms },
      ],
      R.cvrp.rows,
      argBest(R.cvrp.rows, 'distanceKm', -1),
    );
  }
  for (const [key, caption] of [['roster', 'benchRoster'], ['load3d', 'benchLoad'], ['energy', 'benchEnergy'], ['zne', 'benchZne']]) {
    const block = R[key];
    if (!block) continue;
    html += dataTable(
      t(caption, block.scenario || {}),
      block.columns.map((c) => ({ key: c.key, label: c.i18n ? t(c.i18n) : c.label, num: c.num, fmt: c.num ? (v) => nf(v, c.digits ?? 2) : c.bool ? yesNo : undefined })),
      block.rows,
      block.bestIndex ?? -1,
    );
  }
  box.innerHTML = html;
}

// ------------------------------------------------------------------- events

function bindNumberRerender(ids, fn) {
  for (const id of ids) $(id).addEventListener('input', fn);
}

function invalidateFleetPlan() {
  state.cvrpDirty = true;
  $('cvrpCsvDl').disabled = $('cvrpSheet').disabled = true;
  $('cvrpRoadText').textContent = state.lang === 'tr' ? 'Girdi değişti. Sefer föyünü indirmeden önce rotayı yeniden hesaplayın.' : 'Inputs changed. Recompute before exporting dispatch sheets.';
  if (state.cvrp) renderDrivers(state.cvrp.result);
}
function invalidateCutPlan() {
  state.cut = null;
  renderCut();
}

function bind() {
  pqc.bind();
  $('openPqc').addEventListener('click', event => { event.preventDefault(); selectTab('pqc', true); });
  for (const button of document.querySelectorAll('[data-workspace-mode]')) button.addEventListener('click', () => {
    selectTab(button.dataset.workspaceMode === 'business' ? 'marble' : 'hardware');
  });
  window.addEventListener('hashchange', () => selectTab(location.hash.slice(1)));
  $('hardwareRefresh').addEventListener('click', async () => {
    try {
      if (isFile) { renderHardware(); $('hardwareStatus').textContent = 'Paket içindeki kaynak dosya görüntüleniyor.'; return; }
      const response = await fetch('/api/hardware-validation');
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const data = await response.json(); renderHardware(data);
      $('hardwareStatus').textContent = 'Sunucudaki sonuç dosyası yeniden okundu. Yeni QPU işi gönderilmedi.';
    } catch (err) { $('hardwareStatus').textContent = 'Kaynak yenilenemedi: ' + err.message; }
  });

  for (const tab of tabs) {
    tab.addEventListener('click', () => selectTab(tab.dataset.tab));
    tab.addEventListener('keydown', (event) => {
      const visibleTabs = tabs.filter(t => !t.hidden);
      const i = visibleTabs.indexOf(tab);
      let j = -1;
      if (event.key === 'ArrowRight') j = (i + 1) % visibleTabs.length;
      if (event.key === 'ArrowLeft') j = (i - 1 + visibleTabs.length) % visibleTabs.length;
      if (event.key === 'Home') j = 0;
      if (event.key === 'End') j = visibleTabs.length - 1;
      if (j >= 0) {
        event.preventDefault();
        selectTab(visibleTabs[j].dataset.tab, true);
      }
    });
  }
  for (const btn of document.querySelectorAll('[data-lang]')) {
    btn.addEventListener('click', () => {
      state.lang = btn.dataset.lang;
      store('lang', state.lang);
      applyI18n();
    });
  }
  $('themeToggle').addEventListener('click', () => setTheme(state.theme === 'dark' ? 'light' : 'dark'));

  for (const btn of document.querySelectorAll('[data-mode]')) btn.addEventListener('click', () => setMode(btn.dataset.mode));
  $('labN').addEventListener('input', () => {
    $('labNOut').textContent = $('labN').value;
  });
  $('labForm').addEventListener('submit', (event) => {
    event.preventDefault();
    withBusy($('labRun'), runLab);
  });
  $('qasmCopy').addEventListener('click', async () => {
    const copyLabel = $('qasmCopy').querySelector('span');
    try {
      await navigator.clipboard.writeText($('qasmCode').textContent);
      copyLabel.textContent = t('copied');
    } catch {
      const range = document.createRange();
      range.selectNodeContents($('qasmCode'));
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    }
    setTimeout(() => {
      copyLabel.textContent = t('copy');
    }, 1600);
  });
  $('qasmDownload').addEventListener('click', () => {
    if (!state.lab) return;
    const blob = new Blob([state.lab.qasm], { type: 'text/plain' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `quboforge-qaoa-n${state.lab.n}-seed${state.lab.seed}.qasm`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });

  for (const btn of document.querySelectorAll('[data-preset]')) {
    btn.addEventListener('click', () => {
      loadPreset(btn.dataset.preset);
      withBusy($('cutRun'), runCut);
    });
  }
  for (const btn of document.querySelectorAll('[data-cutmode]')) btn.addEventListener('click', () => { setCutMode(btn.dataset.cutmode); invalidateCutPlan(); });
  for (const id of ['cutW', 'cutH', 'cutKerf']) $(id).addEventListener('input', invalidateCutPlan);
  const list = $('cutParts');
  list.addEventListener('input', (event) => {
    const field = event.target.dataset.f;
    const card = event.target.closest('[data-row]');
    if (!field || !card) return;
    const part = state.parts[Number(card.dataset.row)];
    if (!part) return;
    if (field === 'rotate') part.rotate = event.target.checked;
    else if (field === 'label') {
      part.label = event.target.value;
      part.labelEn = event.target.value;
    } else part[field] = event.target.value;
    $('cutCount').textContent = partsCountText();
    invalidateCutPlan();
  });
  list.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-del]');
    if (!btn) return;
    state.parts.splice(Number(btn.dataset.del), 1);
    invalidateCutPlan();
    renderParts();
  });
  $('cutAdd').addEventListener('click', () => {
    invalidateCutPlan();
    state.parts.push({ id: nextPartId(), label: I18N.tr.newPart, labelEn: I18N.en.newPart, w: 400, h: 300, qty: 2, rotate: true });
    renderParts();
  });
  $('cutForm').addEventListener('submit', (event) => {
    event.preventDefault();
    withBusy($('cutRun'), runCut);
  });
  bindNumberRerender(['cutPrice', 'cutJobs', 'cutFx'], renderCut);
  $('cutCsvApply').addEventListener('click', () => importParts($('cutCsv').value));
  bindFileDrop($('cutImport'), $('cutCsvFile'), text => { $('cutCsv').value = text; $('cutImport').open = true; importParts(text); }, msg => setCutMessage(msg, true));
  bindFileDrop($('cvrpDrop'), $('cvrpCsvFile'), async text => { $('cvrpCsv').value = text; await importStops(true); }, msg => setStopsMessage(msg, true));
  $('cutCsvSample').addEventListener('click', () => downloadText(`quboforge-parca-listesi-${fileStamp()}.csv`, cutSampleCsv(), 'text/csv;charset=utf-8'));
  $('cutDxf').addEventListener('click', downloadCutDxf);
  $('cutJson').addEventListener('click', downloadCutJson);
  $('cutSheet').addEventListener('click', () => {
    if (state.cut) downloadText(`quboforge-kesim-semasi-${slugify(state.preset)}-${fileStamp()}.html`, cutSheetHtml(), 'text/html;charset=utf-8');
  });

  for (const btn of document.querySelectorAll('[data-cvrp-preset]')) {
    btn.addEventListener('click', () => {
      loadCvrpPreset(btn.dataset.cvrpPreset);
      solveCvrp(false);
    });
  }
  $('cvrpN').addEventListener('input', () => {
    $('cvrpNOut').textContent = $('cvrpN').value;
  });
  $('cvrpK').addEventListener('input', () => {
    $('cvrpKOut').textContent = $('cvrpK').value;
    invalidateFleetPlan();
  });
  $('cvrpForm').addEventListener('submit', (event) => {
    event.preventDefault();
    solveCvrp(false);
  });
  bindNumberRerender(['cvrpDays', 'cvrpFx'], renderCvrp);
  for (const id of ['cvrpFuel', 'cvrpPrice', 'fleetDriverCost', 'fleetDeparture', 'cvrpCap']) $(id).addEventListener('change', () => solveCvrp(false, true));
  $('cvrpLive').addEventListener('click', () => {
    if (isFile) {
      $('cvrpProvider').textContent = t('liveNeedsServer');
      $('cvrpGoogle').open = true;
      return;
    }
    solveCvrp(true, true);
  });
  $('cvrpKeyBtn').addEventListener('click', () => {
    const drawer = $('cvrpGoogle');
    drawer.open = true;
    drawer.scrollIntoView({ block: 'nearest', behavior: reducedMotion ? 'auto' : 'smooth' });
    $('cvrpKey').focus({ preventScroll: true });
  });
  $('cvrpKeyApply').addEventListener('click', applyKey);
  $('cvrpKeyClear').addEventListener('click', clearKey);
  $('cvrpKey').addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    applyKey();
  });
  $('cvrpKeyRemember').addEventListener('change', () => {
    if (currentKey()) storeKey($('cvrpKeyRemember').checked ? state.gkey : '');
  });
  $('mapAddStop').addEventListener('click', () => setAddStops(!state.addStops));
  for (const btn of document.querySelectorAll('[data-basemap]')) btn.addEventListener('click', () => setBasemap(btn.dataset.basemap));
  $('cvrpAddrBtn').addEventListener('click', () => withBusyAsync($('cvrpAddrBtn'), searchAddress, 'cvrp'));
  $('cvrpAddr').addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    withBusyAsync($('cvrpAddrBtn'), searchAddress, 'cvrp');
  });
  $('cvrpAddrResults').addEventListener('click', (event) => {
    const add = event.target.closest('[data-addr-add]');
    const depot = event.target.closest('[data-addr-depot]');
    if (add) useAddress(Number(add.dataset.addrAdd), false);
    else if (depot) useAddress(Number(depot.dataset.addrDepot), true);
  });
  $('cvrpStops').addEventListener('input', (event) => {
const wf = event.target.dataset.windowField;
    if (wf) { const row = event.target.closest('[data-stop]'); state.fleet.stops[Number(row.dataset.stop)][wf] = event.target.value; invalidateFleetPlan(); return; }
    const i = event.target.dataset.demand;
    if (i === undefined || !state.fleet || !state.fleet.stops[Number(i)]) return;
    state.fleet.stops[Number(i)].demand = Math.max(0, num(event.target.value));
    invalidateFleetPlan();
    const total = state.fleet.stops.reduce((a, s) => a + Math.max(0, num(s.demand)), 0);
    $('cvrpStopCount').textContent = t('stopsCount', { n: state.fleet.stops.length, d: nf(total) });
  });
  $('cvrpStops').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-stop-del]');
    if (!btn || !state.fleet || state.fleet.kind !== 'geo') return;
    if (state.fleet.stops.length <= 2) {
      showError('cvrp', t('errFewStops'));
      return;
    }
    state.fleet.stops.splice(Number(btn.dataset.stopDel), 1);
    fleetChanged(true);
  });
  $('cvrpCsvApply').addEventListener('click', () => withBusyAsync($('cvrpCsvApply'), () => importStops(false), 'cvrp'));
  $('cvrpCsvReplace').addEventListener('click', () => withBusyAsync($('cvrpCsvReplace'), () => importStops(true), 'cvrp'));
  $('cvrpCsvSample').addEventListener('click', () => downloadText(`quboforge-duraklar-${fileStamp()}.csv`, stopsSampleCsv(), 'text/csv;charset=utf-8'));
  $('cvrpCsvDl').addEventListener('click', () => {
    if (!state.cvrp || state.cvrpDirty || !state.cvrp.result.validation.optimized.ok) return;
    const csv = '﻿' + qf.cvrp.dispatchCsv(state.cvrp.result, { lang: state.lang });
    downloadText(`quboforge-sefer-emri-${state.cvrpPreset}-${fileStamp()}.csv`, csv, 'text/csv;charset=utf-8');
  });
  $('cvrpSheet').addEventListener('click', () => {
    if (state.cvrp && !state.cvrpDirty && state.cvrp.result.validation.optimized.ok) downloadText(`quboforge-sofor-foyu-${state.cvrpPreset}-${fileStamp()}.html`, driverSheetHtml(), 'text/html;charset=utf-8');
  });
  for (const btn of document.querySelectorAll('[data-cvrp-obj]')) {
    btn.addEventListener('click', () => {
      state.cvrpObjective = btn.dataset.cvrpObj;
      syncTrafficControls();
      solveCvrp(false, true);
    });
  }
  for (const btn of document.querySelectorAll('[data-cvrp-traffic]')) {
    btn.addEventListener('click', () => {
      $('fleetDeparture').value = qf.traffic.TRAFFIC_PROFILES[btn.dataset.cvrpTraffic].clock || '08:00';
      state.cvrpTraffic = btn.dataset.cvrpTraffic;
      syncTrafficControls();
      solveCvrp(false, true);
    });
  }
  for (const btn of document.querySelectorAll('[data-cvrp-layer]')) {
    btn.addEventListener('click', () => {
      state.cvrpLayer = btn.dataset.cvrpLayer === 'classic' ? 'classic' : 'forge';
      renderCvrp();
    });
  }
  $('mapZoomIn').addEventListener('click', () => fleetMap && fleetMap.zoomBy(1.6));
  $('mapZoomOut').addEventListener('click', () => fleetMap && fleetMap.zoomBy(1 / 1.6));
  $('mapReset').addEventListener('click', () => fleetMap && fleetMap.reset());

  for (const btn of document.querySelectorAll('[data-ind]')) btn.addEventListener('click', () => setIndustryView(btn.dataset.ind));
  $('rosterForm').addEventListener('submit', (event) => {
    event.preventDefault();
    withBusy($('rosterRun'), runRoster);
  });
  $('loadForm').addEventListener('submit', (event) => {
    event.preventDefault();
    withBusy($('loadRun'), runLoad);
  });
  bindNumberRerender(['loadPrice'], renderLoad);
  $('energyForm').addEventListener('submit', (event) => {
    event.preventDefault();
    withBusy($('energyRun'), runEnergy);
  });
  bindNumberRerender(['enDays', 'enFx'], renderEnergy);

  $('zneN').addEventListener('input', () => {
    $('zneNOut').textContent = $('zneN').value;
  });
  $('zneForm').addEventListener('submit', (event) => {
    event.preventDefault();
    withBusy($('zneRun'), runZne);
  });

  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      drawLab(1);
      if (fleetMap && state.tab === 'cvrp') fleetMap.draw();
    }, 120);
  });
}

function init() {
  const qLang = (() => { try { return new URLSearchParams(location.search).get('lang'); } catch { return null; } })();
  const storedLang = recall('lang');
  const chosen = qLang || storedLang;
  if (chosen) {
    const c = String(chosen).toLowerCase().slice(0, 2);
    state.lang = c === 'tr' ? 'tr' : 'en';
    if (qLang) store('lang', c);
  }
  const globalPresetSel = $('cvrpGlobalPreset');
  if (globalPresetSel) {
    globalPresetSel.addEventListener('change', () => {
      applyCvrpPreset(globalPresetSel.value);
      for (const b of document.querySelectorAll('[data-cvrp-preset]')) {
        b.setAttribute('aria-pressed', String(b.dataset.cvrpPreset === globalPresetSel.value));
      }
    });
  }
  const theme = recall('theme');
  if (theme === 'dark' || theme === 'light') state.theme = theme;
  root.dataset.theme = state.theme;
  document.body.dataset.protocol = isFile ? 'file' : 'http';
  const basemap = recall('basemap');
  if (basemap === 'dark' || basemap === 'light') state.basemap = basemap;
  const marble = initMarble();
  renderHardware();
  bind();
  syncTrafficControls(true);
  if (window.QuboFleetMap) {
    fleetMap = window.QuboFleetMap.create($('cvrpMap'), {
      tiles: !isFile,
      tileUrl: '/api/map-tile/{z}/{x}/{y}.png',
      basemap: state.basemap,
      onPick: addStopAt,
    });
  }
  setBasemap(state.basemap);
  if (!isFile) restoreKey();
  loadPreset(state.preset);
  loadCvrpPreset(state.cvrpPreset);
  initFactoryProfile({ marble, snapshotFleet: snapshotFactoryFleet, restoreFleet: restoreFactoryFleet, download: downloadText });
  loadMapConfig();
  setMode('dsb');
  setIndustryView('roster');
  applyI18n();
  runLab();
  // The fleet studio opens first unless the address asks for another tab (#lab, #cut, ...).
  selectTab(location.hash.replace('#', '') || 'cvrp');
  document.body.dataset.ready = '1';
}

init();

/* SPDX-License-Identifier: Apache-2.0 */
/* quboforge.com site script. Classic script, no dependencies, works from http:// and file://.
   - site pages load it synchronously in <head> so language and theme are set before first paint;
   - the studio loads it deferred and only gets the site-bar helpers (the studio bundle owns language/theme).
   Preferences share the studio keys: localStorage quboforge.lang / quboforge.theme. */
(function () {
  'use strict';

  var root = document.documentElement;
  var isFile = location.protocol === 'file:';
  var STORE = 'quboforge.';

  function recall(key) {
    try {
      return localStorage.getItem(STORE + key);
    } catch (e) {
      return null;
    }
  }
  function store(key, value) {
    try {
      localStorage.setItem(STORE + key, value);
    } catch (e) {
      /* storage unavailable: the preference does not persist */
    }
  }
  function isStudio() {
    return !!(document.body && document.body.getAttribute('data-page') === 'studio');
  }

  // ------------------------------------------------------------------ boot (before paint)
  var trTitle = document.title;
  var SUPPORTED_25_GLOBAL = ['en','tr','fr','de','es','ar','pt','it','nl','ru','zh','ja','ko','hi','id','pl','uk','sv','no','da','fi','el','cs','ro','he'];
  function currentLang() {
    var c = String(root.lang || 'en').toLowerCase().slice(0, 2);
    return SUPPORTED_25_GLOBAL.indexOf(c) !== -1 ? c : 'en';
  }
  function applyLang(lang) {
    root.lang = lang;
    root.dir = (lang === 'ar' || lang === 'he') ? 'rtl' : 'ltr';
    var en = root.getAttribute('data-title-en');
    if (en) document.title = lang === 'tr' ? trTitle : en;
    var buttons = document.querySelectorAll('[data-setlang]');
    for (var i = 0; i < buttons.length; i++) buttons[i].setAttribute('aria-pressed', String(buttons[i].getAttribute('data-setlang') === lang));
    var sels = document.querySelectorAll('.lang-select');
    for (var s = 0; s < sels.length; s++) sels[s].value = lang;
    if (window.QuboGlobalI18n) window.QuboGlobalI18n.applyGlobalPhrases(lang);
    var themeBtn = document.getElementById('siteTheme');
    if (themeBtn) themeBtn.setAttribute('aria-label', lang === 'tr' ? 'Renk temasını değiştir' : 'Switch colour theme');
  }
  function applyTheme(theme) {
    root.setAttribute('data-theme', theme);
  }

  try {
    var qStudio = new URLSearchParams(location.search).get('lang');
    if (qStudio && SUPPORTED_25_GLOBAL.indexOf(qStudio.toLowerCase()) !== -1) {
      store('lang', qStudio.toLowerCase());
      root.lang = qStudio.toLowerCase();
      root.dir = (qStudio.toLowerCase() === 'ar' || qStudio.toLowerCase() === 'he') ? 'rtl' : 'ltr';
    }
  } catch (e) {}

  if (!isStudio()) {
    var queryLang = null;
    try {
      queryLang = new URLSearchParams(location.search).get('lang');
    } catch (e) {
      queryLang = null;
    }
    var SUPPORTED_25 = ['en','tr','fr','de','es','ar','pt','it','nl','ru','zh','ja','ko','hi','id','pl','uk','sv','no','da','fi','el','cs','ro','he'];
    function detectVisitorLang() {
      try {
        var navs = (navigator.languages && navigator.languages.length) ? navigator.languages : [navigator.language || 'en'];
        for (var k = 0; k < navs.length; k++) {
          var c = String(navs[k] || '').toLowerCase().slice(0, 2);
          if (SUPPORTED_25.indexOf(c) !== -1) return c;
        }
      } catch (e) {}
      return 'en';
    }
    var savedLang = recall('lang');
    var lang = (queryLang && SUPPORTED_25.indexOf(queryLang.toLowerCase()) !== -1) ? queryLang.toLowerCase()
      : (savedLang && SUPPORTED_25.indexOf(savedLang.toLowerCase()) !== -1) ? savedLang.toLowerCase()
      : detectVisitorLang();
    root.lang = lang;
    root.dir = (lang === 'ar' || lang === 'he') ? 'rtl' : 'ltr';
    var theme = recall('theme');
    applyTheme(theme === 'light' ? 'light' : 'dark');
  }

  // ------------------------------------------------------------------ helpers
  function L(tr, en) {
    return '<span lang="tr">' + tr + '</span><span lang="en">' + en + '</span>';
  }
  function fmt(value, digits, lang) {
    return new Intl.NumberFormat(lang === 'en' ? 'en-US' : 'tr-TR', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
  }
  function both(value, digits) {
    return L(fmt(value, digits, 'tr'), fmt(value, digits, 'en'));
  }
  function pct(value, digits) {
    return L('%' + fmt(value, digits, 'tr'), fmt(value, digits, 'en') + '%');
  }
  function cssVar(name) {
    return getComputedStyle(root).getPropertyValue(name).trim();
  }

  // ------------------------------------------------------------------ file:// links
  /** Folder links ("../docs/", "./", "../studio/#cut") need an explicit index.html on file://. */
  function fixFileLinks() {
    if (!isFile) return;
    var links = document.querySelectorAll('a[href]');
    for (var i = 0; i < links.length; i++) {
      var href = links[i].getAttribute('href');
      if (!href || /^(?:[a-z][a-z0-9+.-]*:|\/\/|\/|#)/i.test(href)) continue;
      var hash = '';
      var at = href.indexOf('#');
      if (at >= 0) {
        hash = href.slice(at);
        href = href.slice(0, at);
      }
      if (href === '' ) continue;
      if (href === '.' || href === '..') href += '/';
      if (href.charAt(href.length - 1) === '/') links[i].setAttribute('href', href + 'index.html' + hash);
    }
  }

  // ------------------------------------------------------------------ copy buttons
  function copyText(text, button) {
    function done() {
      button.setAttribute('data-done', '1');
      setTimeout(function () {
        button.removeAttribute('data-done');
      }, 1600);
    }
    function fallback() {
      var area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.left = '0';
      area.style.top = '0';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      try {
        document.execCommand('copy');
      } catch (e) {
        /* nothing else to try */
      }
      area.remove();
      done();
    }
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done, fallback);
    else fallback();
  }
  function bindCopy() {
    document.addEventListener('click', function (event) {
      var button = event.target.closest ? event.target.closest('[data-copy]') : null;
      if (!button) return;
      var id = button.getAttribute('data-copy');
      var source = null;
      if (id) source = document.getElementById(id);
      if (!source) {
        var box = button.closest('.code, .cmd');
        source = box ? box.querySelector('pre:not([hidden]) code, pre:not([hidden]), code') : null;
      }
      if (source) copyText(source.textContent.replace(/\s+$/, '') + '\n', button);
    });
  }

  // ------------------------------------------------------------------ tabs (code samples, install box)
  function selectKind(kind) {
    var groups = document.querySelectorAll('[data-tabs]');
    for (var g = 0; g < groups.length; g++) {
      var tabs = groups[g].querySelectorAll('[data-kind]');
      var has = false;
      for (var i = 0; i < tabs.length; i++) if (tabs[i].getAttribute('data-kind') === kind) has = true;
      if (!has) continue;
      for (var j = 0; j < tabs.length; j++) {
        var on = tabs[j].getAttribute('data-kind') === kind;
        var paneId = tabs[j].getAttribute('aria-controls');
        var pane = paneId ? document.getElementById(paneId) : null;
        if (tabs[j].getAttribute('role') === 'tab') tabs[j].setAttribute('aria-selected', String(on));
        else tabs[j].setAttribute('aria-pressed', String(on));
        if (pane) pane.hidden = !on;
      }
    }
    store('codekind', kind);
  }
  function bindTabs() {
    document.addEventListener('click', function (event) {
      var tab = event.target.closest ? event.target.closest('[data-tabs] [data-kind]') : null;
      if (tab) selectKind(tab.getAttribute('data-kind'));
    });
    var saved = recall('codekind');
    if (saved && /^(curl|fetch|python|js|npm|pip)$/.test(saved)) selectKind(saved);
  }

  // ------------------------------------------------------------------ header controls
  function bindHeader() {
    var langButtons = document.querySelectorAll('[data-setlang]');
    for (var i = 0; i < langButtons.length; i++) {
      langButtons[i].addEventListener('click', function () {
        var next = this.getAttribute('data-setlang');
        store('lang', next);
        applyLang(next);
        redrawHero();
      });
    }
    var themeBtn = document.getElementById('siteTheme');
    if (themeBtn) {
      themeBtn.addEventListener('click', function () {
        var next = root.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
        store('theme', next);
        applyTheme(next);
        redrawHero();
      });
    }
    // Close open <details> menus on outside click, Escape, or after following a link.
    document.addEventListener('click', function (event) {
      var open = document.querySelectorAll('details.menu[open], .nav details[open]');
      for (var j = 0; j < open.length; j++) {
        if (!open[j].contains(event.target) || (event.target.closest && event.target.closest('a'))) open[j].removeAttribute('open');
      }
    });
    document.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape') return;
      var open = document.querySelectorAll('details.menu[open], .nav details[open]');
      for (var j = 0; j < open.length; j++) open[j].removeAttribute('open');
    });
  }

  // ------------------------------------------------------------------ docs table of contents
  function bindToc() {
    var toc = document.querySelector('.toc');
    if (!toc || !('IntersectionObserver' in window)) return;
    var links = toc.querySelectorAll('a[href^="#"]');
    var map = {};
    for (var i = 0; i < links.length; i++) map[links[i].getAttribute('href').slice(1)] = links[i];
    var observer = new IntersectionObserver(
      function (entries) {
        for (var k = 0; k < entries.length; k++) {
          if (!entries[k].isIntersecting) continue;
          var link = map[entries[k].target.id];
          if (!link) continue;
          for (var m = 0; m < links.length; m++) links[m].classList.remove('active');
          link.classList.add('active');
        }
      },
      { rootMargin: '-80px 0px -70% 0px' },
    );
    for (var id in map) {
      var section = document.getElementById(id);
      if (section) observer.observe(section);
    }
  }

  // ------------------------------------------------------------------ benchmark cards
  /** Replace the reference values with measured ones when benchmarks/results.json was generated. */
  function applyBench() {
    var R = window.QUBOFORGE_BENCH;
    var cards = document.querySelectorAll('[data-bench]');
    if (!cards.length || !R || typeof R !== 'object') return;
    function last(rows) {
      return rows && rows.length ? rows[rows.length - 1] : null;
    }
    function set(card, slot, html) {
      var el = card.querySelector('[data-slot="' + slot + '"]');
      if (el && html !== null) el.innerHTML = html;
    }
    var date = R.meta && R.meta.generatedAt ? String(R.meta.generatedAt).slice(0, 10) : '';
    for (var i = 0; i < cards.length; i++) {
      var card = cards[i];
      var kind = card.getAttribute('data-bench');
      var value = null;
      var detail = null;
      try {
        if (kind === 'cutting' && R.cutting) {
          var c = null;
          for (var k = 0; k < R.cutting.length; k++) if (R.cutting[k].scenario && R.cutting[k].scenario.name === 'glass_facade') c = R.cutting[k];
          if (c) {
            var f = c.rows[0];
            var z = last(c.rows);
            value = f.sheets + ' &rarr; ' + z.sheets + ' <small>' + L('plaka', 'sheets') + '</small>';
            detail = L('Fire ', 'Waste ') + pct(z.wastePct, 2) + ' &middot; ' + L('alan alt sınırı ', 'area lower bound ') + c.scenario.lowerBoundSheets + ' &middot; ' + c.scenario.parts + L(' cam', ' panes');
          }
        } else if (kind === 'roster' && R.roster) {
          var r = last(R.roster.rows);
          value = r.shortfall + ' <small>' + L('açık vardiya', 'open shifts') + '</small>';
          detail = r.hard + L(' kural ihlali', ' rule violations') + ' &middot; ' + R.roster.scenario.e + L(' kişi', ' staff') + ' &times; ' + R.roster.scenario.d + L(' gün', ' days');
        } else if (kind === 'energy' && R.energy) {
          var e0 = R.energy.rows[0];
          var e1 = last(R.energy.rows);
          value = pct(e1.savingPct, 2);
          detail = L('Günlük maliyet ', 'Daily cost ') + both(e0.cost, 0) + ' &rarr; ' + both(e1.cost, 0) + ' TRY';
        } else if (kind === 'cvrp' && R.cvrp) {
          var v0 = R.cvrp.rows[0];
          var v1 = last(R.cvrp.rows);
          value = pct(R.cvrp.improvementPct, 2);
          detail = L('Mesafe ', 'Distance ') + both(v0.distanceKm, 1) + ' &rarr; ' + both(v1.distanceKm, 1) + ' km';
        } else if (kind === 'load3d' && R.load3d) {
          var b = last(R.load3d.rows);
          value = b.intersections + ' <small>' + L('kesişim', 'intersections') + '</small>';
          detail = b.containers + L(' konteyner', ' containers') + ' &middot; ' + L('doluluk ', 'fill ') + pct(b.fillPct, 1) + ' &middot; ' + R.load3d.scenario.n + L(' koli', ' boxes');
        } else if (kind === 'zne' && R.zne) {
          value = both(R.zne.errorReduction, 2) + '<small>x</small>';
          detail = L('Richardson (1, 3, 5) &middot; ', 'Richardson (1, 3, 5) &middot; ') + R.zne.scenario.n + L(' kübit, p = 1', ' qubits, p = 1');
        }
      } catch (err) {
        value = null;
      }
      if (value === null) continue;
      set(card, 'value', value);
      set(card, 'detail', detail);
      var status = card.querySelector('[data-slot="status"]');
      if (status) {
        status.setAttribute('data-state', 'measured');
        status.innerHTML = L('Ölçüldü ' + date, 'Measured ' + date);
      }
    }
    var note = document.getElementById('benchNote');
    if (note) note.setAttribute('data-state', 'measured');
  }

  /**
   * SEO pages quote the same measurements in their hero facts ([data-fact]); once
   * benchmarks/results.json exists (web/bench-data.js) they show the measured values,
   * so the static text can never contradict `npm run bench`.
   */
  function applyFacts() {
    var R = window.QUBOFORGE_BENCH;
    var facts = document.querySelectorAll('[data-fact]');
    if (!facts.length || !R || typeof R !== 'object') return;
    for (var i = 0; i < facts.length; i++) {
      var fact = facts[i];
      var slot = fact.querySelector('[data-slot="value"]');
      if (!slot) continue;
      var kind = fact.getAttribute('data-fact');
      var html = null;
      try {
        var rows = kind === 'energy' ? R.energy && R.energy.rows : R.roster && R.roster.rows;
        var last = rows && rows.length ? rows[rows.length - 1] : null;
        if (!last) continue;
        if (kind === 'roster') html = L(last.shortfall + ' açık vardiya', last.shortfall + ' open shifts');
        else if (kind === 'rosterHard') html = L(last.hard + ' ihlal', last.hard + ' violations');
        else if (kind === 'energy') html = L('%' + fmt(last.savingPct, 2, 'tr') + ' maliyet düşüşü', fmt(last.savingPct, 2, 'en') + '% lower cost');
      } catch (err) {
        html = null;
      }
      if (html !== null) {
        slot.innerHTML = html;
        fact.setAttribute('data-state', 'measured');
      }
    }
  }

  // ------------------------------------------------------------------ hero: live dSB phase space
  var hero = null;

  function xorshift(seed) {
    var s = seed >>> 0 || 1;
    return function () {
      s ^= s << 13;
      s >>>= 0;
      s ^= s >>> 17;
      s ^= s << 5;
      s >>>= 0;
      return s / 4294967296;
    };
  }

  /** Random d-regular simple graph by the pairing model (n * d even). */
  function regularGraph(n, d, rand) {
    for (var attempt = 0; attempt < 500; attempt++) {
      var stubs = [];
      for (var i = 0; i < n; i++) for (var k = 0; k < d; k++) stubs.push(i);
      for (var a = stubs.length - 1; a > 0; a--) {
        var b = Math.floor(rand() * (a + 1));
        var t = stubs[a];
        stubs[a] = stubs[b];
        stubs[b] = t;
      }
      var seen = {};
      var edges = [];
      var ok = true;
      for (var p = 0; p < stubs.length; p += 2) {
        var u = Math.min(stubs[p], stubs[p + 1]);
        var w = Math.max(stubs[p], stubs[p + 1]);
        if (u === w || seen[u * n + w]) {
          ok = false;
          break;
        }
        seen[u * n + w] = 1;
        edges.push([u, w]);
      }
      if (ok) return edges;
    }
    var ring = [];
    for (var r = 0; r < n; r++) ring.push([Math.min(r, (r + 1) % n), Math.max(r, (r + 1) % n)]);
    return ring;
  }

  /**
   * Discrete simulated bifurcation (Goto et al. 2021) on Max-Cut, E(s) = sum_edges s_i s_j:
   *   y_i += [ -(a0 - a(t)) x_i + c0 f_i ] dt,   f_i = -sum_{j in N(i)} sgn(x_j)
   *   x_i += a0 y_i dt,   |x_i| > 1  =>  x_i = sgn(x_i), y_i = 0
   * followed by a 1-opt polish. Records every frame for the playback.
   */
  function runDsb(n, seed) {
    var rand = xorshift(seed * 2654435761);
    var edges = regularGraph(n, 3, rand);
    var adj = [];
    for (var i = 0; i < n; i++) adj.push([]);
    for (var e = 0; e < edges.length; e++) {
      adj[edges[e][0]].push(edges[e][1]);
      adj[edges[e][1]].push(edges[e][0]);
    }
    var steps = 260;
    var dt = 0.5;
    var a0 = 1;
    var c0 = 0.5 / Math.sqrt(3);
    var x = new Float64Array(n);
    var y = new Float64Array(n);
    for (var q = 0; q < n; q++) {
      x[q] = 0.02 * (rand() - 0.5);
      y[q] = 0.02 * (rand() - 0.5);
    }
    var frames = [];
    var t0 = performance.now();
    var bestCut = -1;
    var bestSpins = null;
    function cutOf(spins) {
      var c = 0;
      for (var m = 0; m < edges.length; m++) if (spins[edges[m][0]] !== spins[edges[m][1]]) c++;
      return c;
    }
    for (var step = 0; step <= steps; step++) {
      var frame = new Float32Array(2 * n);
      for (var j = 0; j < n; j++) {
        frame[2 * j] = x[j];
        frame[2 * j + 1] = y[j];
      }
      frames.push(frame);
      if (step === steps) break;
      var at = (a0 * step) / steps;
      for (var s = 0; s < n; s++) {
        var field = 0;
        for (var h = 0; h < adj[s].length; h++) field -= x[adj[s][h]] >= 0 ? 1 : -1;
        y[s] += (-(a0 - at) * x[s] + c0 * field) * dt;
      }
      for (var v = 0; v < n; v++) {
        x[v] += a0 * y[v] * dt;
        if (x[v] > 1) {
          x[v] = 1;
          y[v] = 0;
        } else if (x[v] < -1) {
          x[v] = -1;
          y[v] = 0;
        }
      }
      if (step > steps / 2) {
        var spins = new Int8Array(n);
        for (var z = 0; z < n; z++) spins[z] = x[z] >= 0 ? 1 : -1;
        var cut = cutOf(spins);
        if (cut > bestCut) {
          bestCut = cut;
          bestSpins = spins;
        }
      }
    }
    var rawCut = bestCut;
    // 1-opt polish: flip any spin that increases the cut.
    var improved = true;
    while (improved) {
      improved = false;
      for (var f = 0; f < n; f++) {
        var gain = 0;
        for (var g = 0; g < adj[f].length; g++) gain += bestSpins[adj[f][g]] === bestSpins[f] ? 1 : -1;
        if (gain > 0) {
          bestSpins[f] = -bestSpins[f];
          improved = true;
        }
      }
    }
    var elapsed = performance.now() - t0;
    var yMax = 0.05;
    for (var fr = 0; fr < frames.length; fr++) for (var l = 1; l < frames[fr].length; l += 2) yMax = Math.max(yMax, Math.abs(frames[fr][l]));
    return { n: n, seed: seed, edges: edges.length, steps: steps, frames: frames, spins: bestSpins, cut: cutOf(bestSpins), rawCut: rawCut, ms: elapsed, yMax: yMax };
  }

  function sizeCanvas(canvas) {
    var rect = canvas.getBoundingClientRect();
    var ratio = Math.min(2, window.devicePixelRatio || 1);
    var w = Math.max(1, Math.round(rect.width * ratio));
    var h = Math.max(1, Math.round(rect.height * ratio));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    return { w: w, h: h, ratio: ratio };
  }

  function drawHero(frameIndex) {
    if (!hero || !hero.result) return;
    var canvas = hero.canvas;
    var ctx = canvas.getContext('2d');
    var size = sizeCanvas(canvas);
    var W = size.w;
    var H = size.h;
    var R = hero.result;
    var pad = 26 * size.ratio;
    var sx = function (v) {
      return pad + ((v + 1.15) / 2.3) * (W - 2 * pad);
    };
    var sy = function (v) {
      return H / 2 - (v / (R.yMax * 1.1)) * (H / 2 - pad);
    };
    ctx.clearRect(0, 0, W, H);
    var line = cssVar('--line-strong') || '#34443c';
    var faint = cssVar('--faint') || '#5f7067';
    var up = cssVar('--accent') || '#52e3a4';
    var down = cssVar('--accent-2') || '#8fd3ff';
    // axes and the inelastic walls at x = +-1
    ctx.lineWidth = size.ratio;
    ctx.strokeStyle = line;
    ctx.beginPath();
    ctx.moveTo(pad, H / 2);
    ctx.lineTo(W - pad, H / 2);
    ctx.moveTo(sx(0), pad * 0.6);
    ctx.lineTo(sx(0), H - pad * 0.6);
    ctx.stroke();
    ctx.setLineDash([4 * size.ratio, 4 * size.ratio]);
    ctx.strokeStyle = faint;
    ctx.beginPath();
    ctx.moveTo(sx(-1), pad * 0.6);
    ctx.lineTo(sx(-1), H - pad * 0.6);
    ctx.moveTo(sx(1), pad * 0.6);
    ctx.lineTo(sx(1), H - pad * 0.6);
    ctx.stroke();
    ctx.setLineDash([]);
    // requestAnimationFrame can deliver a VSync timestamp slightly before
    // performance.now() at start, so the index may arrive negative or undefined.
    var last = Math.max(0, Math.min(frameIndex || 0, R.frames.length - 1));
    var stride = Math.max(1, Math.floor(R.frames.length / 140));
    for (var i = 0; i < R.n; i++) {
      var color = R.spins[i] > 0 ? up : down;
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.38;
      ctx.lineWidth = 1.2 * size.ratio;
      ctx.beginPath();
      for (var f = 0; f <= last; f += stride) {
        var px = sx(R.frames[f][2 * i]);
        var py = sy(R.frames[f][2 * i + 1]);
        if (f === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.lineTo(sx(R.frames[last][2 * i]), sy(R.frames[last][2 * i + 1]));
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(sx(R.frames[last][2 * i]), sy(R.frames[last][2 * i + 1]), 3 * size.ratio, 0, Math.PI * 2);
      ctx.fill();
    }
    // pump a(t) progress
    ctx.globalAlpha = 1;
    ctx.fillStyle = line;
    ctx.fillRect(pad, H - 8 * size.ratio, W - 2 * pad, 2 * size.ratio);
    ctx.fillStyle = up;
    ctx.fillRect(pad, H - 8 * size.ratio, ((W - 2 * pad) * last) / (R.frames.length - 1), 2 * size.ratio);
  }

  function heroStats(done) {
    var R = hero.result;
    var set = function (key, html) {
      var el = hero.root.querySelector('[data-stat="' + key + '"]');
      if (el) el.innerHTML = html;
    };
    set('cut', done ? R.cut + ' / ' + R.edges : '&middot;&middot;&middot;');
    set('ratio', done ? pct((100 * R.cut) / R.edges, 1) : '&middot;&middot;&middot;');
    set('steps', String(R.steps));
    set('ms', both(R.ms, 1));
    var label = hero.root.querySelector('[data-stat="label"]');
    if (label) label.innerHTML = 'dSB &middot; N = ' + R.n + ' &middot; ' + L('3-düzenli Max-Cut', '3-regular Max-Cut') + ' &middot; seed ' + R.seed;
  }

  function playHero() {
    if (!hero) return;
    hero.result = runDsb(hero.n, hero.seed);
    var total = hero.result.frames.length;
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    hero.token = (hero.token || 0) + 1;
    var token = hero.token;
    heroStats(false);
    if (reduce) {
      hero.frame = total - 1;
      drawHero(hero.frame);
      heroStats(true);
      return;
    }
    var start = performance.now();
    var duration = 2600;
    function tick(now) {
      if (token !== hero.token) return;
      var k = Math.max(0, Math.min(1, (now - start) / duration));
      hero.frame = Math.round(k * (total - 1));
      drawHero(hero.frame);
      if (k < 1) requestAnimationFrame(tick);
      else heroStats(true);
    }
    drawHero(0);
    requestAnimationFrame(tick);
  }

  function redrawHero() {
    if (hero && hero.result) drawHero(hero.frame);
  }

  function initHero() {
    var rootEl = document.getElementById('heroLab');
    if (!rootEl) return;
    hero = { root: rootEl, canvas: rootEl.querySelector('canvas'), n: 32, seed: 2026, frame: 0, result: null };
    var sizes = rootEl.querySelectorAll('[data-n]');
    for (var i = 0; i < sizes.length; i++) {
      sizes[i].addEventListener('click', function () {
        hero.n = Number(this.getAttribute('data-n'));
        for (var j = 0; j < sizes.length; j++) sizes[j].setAttribute('aria-pressed', String(sizes[j] === this));
        playHero();
      });
    }
    var solve = document.getElementById('heroSolve');
    if (solve) {
      solve.addEventListener('click', function () {
        hero.seed += 1;
        playHero();
      });
    }
    var timer = 0;
    window.addEventListener('resize', function () {
      clearTimeout(timer);
      timer = setTimeout(redrawHero, 100);
    });
    playHero();
  }

  // ------------------------------------------------------------------ init
  function init() {
    fixFileLinks();
    if (isStudio()) return;
    applyLang(currentLang());
    bindHeader();
    bindCopy();
    bindTabs();
    bindToc();
    applyBench();
    applyFacts();
    initHero();
    var year = document.querySelectorAll('[data-year]');
    for (var i = 0; i < year.length; i++) year[i].textContent = String(new Date().getFullYear());
    document.body.setAttribute('data-protocol', isFile ? 'file' : 'http');
    document.body.setAttribute('data-ready', '1');
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  document.addEventListener('DOMContentLoaded', function () {
    if (window.QuboGlobalI18n) {
      window.QuboGlobalI18n.mountDropdown(function (nextLang) {
        store('lang', nextLang);
        if (isStudio()) {
          root.lang = nextLang;
          root.dir = (nextLang === 'ar' || nextLang === 'he') ? 'rtl' : 'ltr';
          var targetBtn = document.querySelector('[data-lang="' + (nextLang === 'tr' ? 'tr' : 'en') + '"], [data-setlang="' + (nextLang === 'tr' ? 'tr' : 'en') + '"]');
          if (targetBtn) targetBtn.click();
          window.QuboGlobalI18n.applyGlobalPhrases(nextLang);
        } else {
          applyLang(nextLang);
        }
      });
      window.QuboGlobalI18n.applyGlobalPhrases(root.lang || 'en');
    }
  });
})();
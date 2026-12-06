/* SPDX-License-Identifier: Apache-2.0 */
/*
 * quantum.o2io.com.tr fleet map: a dependency-free canvas map for the CVRP studio.
 * Classic script (works from file:// and http://), exposes window.QuboFleetMap.
 *
 *   var map = QuboFleetMap.create(canvas, { tiles: true, tileUrl: '/api/map-tile/{z}/{x}/{y}.png',
 *                                           basemap: 'light', onPick: function (lat, lng) {} });
 *   map.setData({ geo: true, depot: {...}, stops: [...], routes: [...], labels: { depot: 'DEPO' } });
 *   map.zoomBy(2); map.reset(); map.draw();
 *   map.setBasemap('light' | 'dark');   // readable street tiles or a softened dark rendering
 *   map.setAddMode(true);               // a click / tap on the map calls onPick(lat, lng)
 *
 * v0.4.0: road polylines carry direction chevrons, the depot is a labelled badge,
 * stops are numbered pins and hovering (or tapping) a pin shows the lines of
 * stops[i].tip (name, load, vehicle and visit order). Routes flagged `pending`
 * are drawn faint and dashed while the real road geometry is being fetched.
 *
 * Geographic data use Web Mercator; plane data (x, y in km) use a linear view.
 * Under http:// street tiles come from the same-origin tile proxy, so the page's
 * Content-Security-Policy (img-src 'self' data:) is never widened. Under file://
 * or offline a schematic vector base (coasts, motorways, city names of Marmara,
 * Aegean and Central Anatolia) is drawn instead and always sits under the tiles.
 */
(function () {
  'use strict';

  // ------------------------------------------------------------ vector base
  // Schematic lines [lat, lng]: accurate to a few hundred metres at best.
  var COAST = [
    // Marmara north shore: Silivri -> Sarayburnu
    [[41.074, 28.246], [41.03, 28.47], [41.02, 28.58], [40.985, 28.68], [40.978, 28.73], [40.96, 28.82], [40.975, 28.87], [40.985, 28.91], [41.0, 28.95], [41.016, 28.985]],
    // Bosphorus, European side: Karakoy -> Rumelifeneri
    [[41.022, 28.975], [41.033, 28.99], [41.042, 29.007], [41.047, 29.027], [41.077, 29.044], [41.085, 29.056], [41.113, 29.058], [41.137, 29.06], [41.167, 29.057], [41.235, 29.11]],
    // Black Sea, European shore
    [[41.235, 29.11], [41.25, 29.02], [41.3, 28.85], [41.35, 28.68], [41.5, 28.3], [41.6, 28.1]],
    // Bosphorus, Asian side: Anadolufeneri -> Haydarpasa, then the Marmara shore to Izmit
    [[41.215, 29.15], [41.135, 29.1], [41.1, 29.065], [41.083, 29.066], [41.072, 29.058], [41.05, 29.05], [41.025, 29.012], [41.01, 29.01], [40.99, 29.025], [40.98, 29.025], [40.968, 29.04], [40.955, 29.09], [40.92, 29.13], [40.885, 29.19], [40.87, 29.25], [40.84, 29.29], [40.815, 29.3], [40.785, 29.35], [40.76, 29.38], [40.77, 29.43], [40.765, 29.53], [40.79, 29.62], [40.77, 29.75], [40.765, 29.92]],
    // Gulf of Izmit south shore -> Gemlik -> Mudanya -> Bandirma
    [[40.765, 29.92], [40.72, 29.82], [40.69, 29.6], [40.66, 29.27], [40.6, 29.05], [40.52, 28.83], [40.43, 29.15], [40.38, 28.88], [40.4, 28.4], [40.35, 27.97], [40.4, 27.79]],
    // Black Sea, Asian shore
    [[41.215, 29.15], [41.18, 29.61], [41.15, 30.15], [41.1, 30.7]],
    // Gulf of Izmir: Urla -> Konak -> Karsiyaka -> Ciglik -> Foca -> Aliaga -> Dikili
    [[38.36, 26.77], [38.37, 26.89], [38.39, 27.0], [38.4, 27.08], [38.42, 27.13], [38.44, 27.14], [38.462, 27.165], [38.46, 27.11], [38.47, 27.07], [38.5, 26.99], [38.55, 26.85], [38.67, 26.75], [38.75, 26.9], [38.8, 26.95], [38.9, 26.93], [39.07, 26.89]],
    // Aegean coast south of Izmir
    [[38.36, 26.77], [38.3, 26.6], [38.2, 26.4], [38.1, 26.6], [38.0, 26.9], [37.95, 27.2], [37.85, 27.25]],
  ];
  var ROADS = [
    // O-3 / O-4 TEM motorway: Kinali -> Hadimkoy -> Mahmutbey -> FSM bridge -> Kurtkoy -> Gebze -> Izmit -> Ankara
    [[41.07, 28.2], [41.13, 28.6], [41.07, 28.79], [41.08, 28.97], [41.09, 29.06], [41.09, 29.09], [41.03, 29.13], [40.97, 29.22], [40.93, 29.3], [40.82, 29.44], [40.78, 29.95], [40.74, 30.4], [40.84, 31.15], [40.74, 31.6], [40.8, 32.2], [40.35, 32.3], [40.02, 32.72]],
    // O-1 / D-100: Beylikduzu -> Bakirkoy -> 15 Temmuz bridge -> Kartal -> Gebze
    [[41.0, 28.64], [40.99, 28.72], [41.0, 28.86], [41.02, 28.92], [41.045, 29.035], [41.02, 29.05], [40.975, 29.1], [40.9, 29.19], [40.885, 29.26], [40.85, 29.33], [40.8, 29.43]],
    // O-7 Northern Marmara motorway via the Yavuz Sultan Selim bridge
    [[41.07, 28.2], [41.17, 28.75], [41.2, 29.11], [41.1, 29.25], [40.94, 29.32], [40.86, 29.48]],
    // Ankara ring O-20
    [[40.02, 32.85], [39.99, 32.97], [39.93, 33.0], [39.86, 32.96], [39.84, 32.85], [39.86, 32.72], [39.94, 32.68], [40.0, 32.72], [40.02, 32.85]],
    // Ankara: Eskisehir road, Konya road, Esenboga road, Kazan road
    [[39.94, 32.68], [39.96, 32.58], [39.58, 32.15]],
    [[39.84, 32.85], [39.79, 32.8], [39.3, 32.7]],
    [[40.0, 32.85], [40.12, 32.99]],
    [[40.0, 32.72], [40.1, 32.71], [40.2, 32.68]],
    // Izmir ring, Izmir - Aydin O-31, Izmir - Manisa, Izmir - Ankara D-300, north to Aliaga
    [[38.49, 27.05], [38.47, 27.22], [38.39, 27.17], [38.33, 27.15]],
    [[38.33, 27.15], [38.16, 27.36], [37.85, 27.85]],
    [[38.47, 27.22], [38.55, 27.33], [38.61, 27.43]],
    [[38.47, 27.22], [38.43, 27.42], [38.5, 27.7]],
    [[38.49, 27.05], [38.6, 27.07], [38.8, 26.97]],
  ];
  var CITIES = [
    ['İstanbul', 41.02, 28.96],
    ['Kocaeli', 40.77, 29.93],
    ['Gebze', 40.8, 29.43],
    ['Bursa', 40.19, 29.06],
    ['Ankara', 39.93, 32.85],
    ['İzmir', 38.42, 27.14],
    ['Manisa', 38.61, 27.43],
  ];

  // -------------------------------------------------------------- projection
  function mercator(lat, lng) {
    var s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
    return [(lng + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
  }

  /** Inverse Web Mercator: world [0, 1]^2 back to [lat, lng]. */
  function unmercator(wx, wy) {
    var n = Math.PI * (1 - 2 * wy);
    var lat = (Math.atan((Math.exp(n) - Math.exp(-n)) / 2) * 180) / Math.PI;
    return [lat, wx * 360 - 180];
  }

  // Softened dark rendering of the street tiles: inverted only by 88 % so street and
  // district names stay legible instead of turning into a grey blur.
  var DARK_TILE_FILTER = 'invert(0.88) hue-rotate(180deg) brightness(1.08) contrast(0.92) saturate(0.4)';

  function cssVar(name, fallback) {
    var v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  }

  function create(canvas, options) {
    options = options || {};
    var state = {
      data: null,
      k: 1,
      cx: 0.5,
      cy: 0.5,
      tiles: Boolean(options.tiles),
      tileUrl: options.tileUrl || '/api/map-tile/{z}/{x}/{y}.png',
      cache: {},
      pending: 0,
      hover: -1,
      raf: 0,
      pointers: {},
      lastPinch: 0,
      fitted: false,
      basemap: options.basemap === 'dark' ? 'dark' : 'light',
      addMode: false,
      onPick: typeof options.onPick === 'function' ? options.onPick : null,
      down: null,
    };

    /** Street tiles in the light rendering: the canvas switches to a light palette under them. */
    function lightStreets() {
      return state.tiles && state.data && state.data.geo && state.basemap === 'light';
    }

    function world(p) {
      if (state.data && state.data.geo) return mercator(p.lat, p.lng);
      return [p.x, -p.y];
    }

    function size() {
      return { w: canvas.clientWidth, h: canvas.clientHeight };
    }

    function toScreen(wx, wy) {
      var s = size();
      return [(wx - state.cx) * state.k + s.w / 2, (wy - state.cy) * state.k + s.h / 2];
    }

    function toWorld(sx, sy) {
      var s = size();
      return [(sx - s.w / 2) / state.k + state.cx, (sy - s.h / 2) / state.k + state.cy];
    }

    function kLimits() {
      if (state.data && state.data.geo) return [256 * Math.pow(2, 3), 256 * Math.pow(2, 18)];
      return [0.05, 1e5];
    }

    function allPoints() {
      var d = state.data;
      if (!d) return [];
      var pts = [world(d.depot)];
      for (var i = 0; i < d.stops.length; i++) pts.push(world(d.stops[i]));
      return pts;
    }

    function fit() {
      var pts = allPoints();
      var s = size();
      if (!pts.length || !s.w || !s.h) return;
      var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (var i = 0; i < pts.length; i++) {
        minX = Math.min(minX, pts[i][0]);
        maxX = Math.max(maxX, pts[i][0]);
        minY = Math.min(minY, pts[i][1]);
        maxY = Math.max(maxY, pts[i][1]);
      }
      var pad = 36;
      var bw = Math.max(maxX - minX, 1e-9);
      var bh = Math.max(maxY - minY, 1e-9);
      var lim = kLimits();
      state.k = Math.max(lim[0], Math.min(lim[1], Math.min((s.w - 2 * pad) / bw, (s.h - 2 * pad) / bh)));
      if (state.data && state.data.geo) state.k = Math.min(state.k, 256 * Math.pow(2, 15));
      state.cx = (minX + maxX) / 2;
      state.cy = (minY + maxY) / 2;
      state.fitted = true;
    }

    function resize() {
      var s = size();
      if (!s.w || !s.h) return false;
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      var W = Math.round(s.w * dpr);
      var H = Math.round(s.h * dpr);
      if (canvas.width !== W || canvas.height !== H) {
        canvas.width = W;
        canvas.height = H;
      }
      return dpr;
    }

    // ---------------------------------------------------------------- tiles
    function tileImage(z, x, y) {
      var key = z + '/' + x + '/' + y;
      var hit = state.cache[key];
      if (hit) return hit;
      var img = new Image();
      hit = { img: img, ready: false };
      state.cache[key] = hit;
      state.pending++;
      img.onload = function () {
        hit.ready = img.naturalWidth > 1;
        state.pending--;
        schedule();
      };
      img.onerror = function () {
        state.pending--;
        setTimeout(function () { if (state.cache[key] === hit && !hit.ready) delete state.cache[key]; }, 3000);
      };
      img.decoding = 'async';
      img.src = state.tileUrl.replace('{z}', z).replace('{x}', x).replace('{y}', y);
      return hit;
    }

    function drawParentFallback(ctx, tz, tx, ty, dx, dy, dSize) {
      for (var step = 1; step <= 3; step++) {
        var pz = tz - step;
        if (pz < 0) break;
        var scale = Math.pow(2, step);
        var px = Math.floor(tx / scale);
        var py = Math.floor(ty / scale);
        var phit = state.cache[pz + '/' + px + '/' + py];
        if (phit && phit.ready && phit.img.naturalWidth > 1) {
          var subW = phit.img.naturalWidth / scale;
          var subH = phit.img.naturalHeight / scale;
          var sx = (tx - px * scale) * subW;
          var sy = (ty - py * scale) * subH;
          ctx.drawImage(phit.img, sx, sy, subW, subH, Math.floor(dx), Math.floor(dy), Math.ceil(dSize) + 1, Math.ceil(dSize) + 1);
          return true;
        }
      }
      return false;
    }

    function drawTiles(ctx, s) {
      var tz = Math.max(2, Math.min(18, Math.floor(Math.log(Math.max(512, state.k) / 256) / Math.LN2)));
      var n = Math.pow(2, tz);
      var a = toWorld(0, 0);
      var b = toWorld(s.w, s.h);
      var x0 = Math.max(0, Math.floor(a[0] * n));
      var x1 = Math.min(n - 1, Math.floor(b[0] * n));
      var y0 = Math.max(0, Math.floor(a[1] * n));
      var y1 = Math.min(n - 1, Math.floor(b[1] * n));
      while ((x1 - x0 + 1) * (y1 - y0 + 1) > 64 && tz > 1) {
        tz -= 1;
        n = Math.pow(2, tz);
        x0 = Math.max(0, Math.floor(a[0] * n));
        x1 = Math.min(n - 1, Math.floor(b[0] * n));
        y0 = Math.max(0, Math.floor(a[1] * n));
        y1 = Math.min(n - 1, Math.floor(b[1] * n));
      }
      var dark = state.basemap === 'dark';
      ctx.save();
      if (dark && 'filter' in ctx) ctx.filter = DARK_TILE_FILTER;
      ctx.globalAlpha = dark ? 0.95 : 1;
      var size1 = state.k / n;
      for (var ty = y0; ty <= y1; ty++) {
        for (var tx = x0; tx <= x1; tx++) {
          var p = toScreen(tx / n, ty / n);
          var t = tileImage(tz, tx, ty);
          if (t.ready) {
            ctx.drawImage(t.img, Math.floor(p[0]), Math.floor(p[1]), Math.ceil(size1) + 1, Math.ceil(size1) + 1);
          } else {
            drawParentFallback(ctx, tz, tx, ty, p[0], p[1], size1);
          }
        }
      }
      ctx.restore();
    }

    // ----------------------------------------------------------- drawing
    function polyline(ctx, list, close) {
      ctx.beginPath();
      for (var i = 0; i < list.length; i++) {
        var w = state.data.geo ? mercator(list[i][0], list[i][1]) : [list[i][0], -list[i][1]];
        var p = toScreen(w[0], w[1]);
        if (i === 0) ctx.moveTo(p[0], p[1]);
        else ctx.lineTo(p[0], p[1]);
      }
      if (close) ctx.closePath();
      ctx.stroke();
    }

    function drawBase(ctx, s, colours) {
      var d = state.data;
      if (!d.geo) {
        // Plane recipe: a km grid.
        ctx.strokeStyle = colours.line;
        ctx.lineWidth = 1;
        var step = 10;
        var a = toWorld(0, 0);
        var b = toWorld(s.w, s.h);
        for (var gx = Math.floor(a[0] / step) * step; gx <= b[0]; gx += step) {
          var p = toScreen(gx, 0);
          ctx.beginPath();
          ctx.moveTo(Math.round(p[0]) + 0.5, 0);
          ctx.lineTo(Math.round(p[0]) + 0.5, s.h);
          ctx.stroke();
        }
        for (var gy = Math.floor(a[1] / step) * step; gy <= b[1]; gy += step) {
          var q = toScreen(0, gy);
          ctx.beginPath();
          ctx.moveTo(0, Math.round(q[1]) + 0.5);
          ctx.lineTo(s.w, Math.round(q[1]) + 0.5);
          ctx.stroke();
        }
        return;
      }
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.strokeStyle = colours.coast;
      ctx.lineWidth = 1.6;
      for (var c = 0; c < COAST.length; c++) polyline(ctx, COAST[c], false);
      ctx.strokeStyle = colours.road;
      ctx.lineWidth = 2.2;
      ctx.setLineDash([]);
      for (var r = 0; r < ROADS.length; r++) polyline(ctx, ROADS[r], false);
      ctx.font = '600 12px ' + colours.sans;
      ctx.fillStyle = colours.city;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (var k = 0; k < CITIES.length; k++) {
        var w = mercator(CITIES[k][1], CITIES[k][2]);
        var sp = toScreen(w[0], w[1]);
        if (sp[0] > -40 && sp[0] < s.w + 40 && sp[1] > -20 && sp[1] < s.h + 20) ctx.fillText(CITIES[k][0], sp[0], sp[1]);
      }
    }

    function routePath(route) {
      var d = state.data;
      if (route.geometry && route.geometry.length > 1) return route.geometry;
      var list = [d.geo ? [d.depot.lat, d.depot.lng] : [d.depot.x, d.depot.y]];
      for (var i = 0; i < route.indices.length; i++) {
        var c = d.stops[route.indices[i]];
        list.push(d.geo ? [c.lat, c.lng] : [c.x, c.y]);
      }
      list.push(list[0]);
      return list;
    }

    /** One path per leg depot -> stop 1 -> ... -> depot; road geometry is split at the point nearest each stop. */
    function legPaths(route) {
      var d = state.data;
      var nodes = [d.depot];
      for (var i = 0; i < route.indices.length; i++) nodes.push(d.stops[route.indices[i]]);
      nodes.push(d.depot);
      var key = function (p) { return d.geo ? [p.lat, p.lng] : [p.x, p.y]; };
      var out = [];
      var g = route.geometry && route.geometry.length > 1 ? route.geometry : null;
      if (!g) {
        for (var k = 1; k < nodes.length; k++) out.push([key(nodes[k - 1]), key(nodes[k])]);
        return out;
      }
      var cuts = [0];
      var from = 0;
      for (var s = 1; s < nodes.length - 1; s++) {
        var target = key(nodes[s]);
        var best = from;
        var bestD = Infinity;
        for (var j = from; j < g.length; j++) {
          var dx = g[j][0] - target[0];
          var dy = g[j][1] - target[1];
          var dd = dx * dx + dy * dy;
          if (dd < bestD) {
            bestD = dd;
            best = j;
          }
        }
        cuts.push(best);
        from = best;
      }
      cuts.push(g.length - 1);
      for (var c = 1; c < cuts.length; c++) out.push(g.slice(cuts[c - 1], Math.max(cuts[c - 1] + 2, cuts[c] + 1)));
      return out;
    }

    function draw() {
      state.raf = 0;
      var dpr = resize();
      if (!dpr || !state.data) return;
      var s = size();
      if (!state.fitted) fit();
      var ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var light = lightStreets();
      var colours = {
        bg: light ? '#f2efe9' : cssVar('--panel', '#121816'),
        casing: light ? '#ffffff' : cssVar('--panel', '#121816'),
        line: cssVar('--line', '#25302b'),
        coast: cssVar('--line-strong', '#3a4a42'),
        road: cssVar('--line', '#25302b'),
        city: cssVar('--muted', '#94a59b'),
        text: cssVar('--text', '#e2ebe5'),
        tipBg: cssVar('--panel', '#121816'),
        tipLine: cssVar('--line-strong', '#3a4a42'),
        accent: cssVar('--accent', '#52e3a4'),
        accentInk: cssVar('--accent-ink', '#04140c'),
        ink: cssVar('--part-ink', '#06100b'),
        sans: cssVar('--sans', 'sans-serif'),
        mono: cssVar('--mono', 'monospace'),
      };
      ctx.fillStyle = colours.bg;
      ctx.fillRect(0, 0, s.w, s.h);
      drawBase(ctx, s, colours);
      if (state.tiles && state.data.geo) drawTiles(ctx, s);
      drawOverlay(ctx, s, colours);
    }

    /** Screen points of a [lat, lng] (or [x, y]) list. */
    function screenPath(list) {
      var out = [];
      for (var i = 0; i < list.length; i++) {
        var w = state.data.geo ? mercator(list[i][0], list[i][1]) : [list[i][0], -list[i][1]];
        out.push(toScreen(w[0], w[1]));
      }
      return out;
    }

    /** Direction chevrons every ~110 px along a route, pointing the way the vehicle drives. */
    function drawChevrons(ctx, list, colour, casing, s) {
      var pts = screenPath(list);
      var spacing = 110;
      var acc = spacing * 0.55;
      for (var i = 1; i < pts.length; i++) {
        var dx = pts[i][0] - pts[i - 1][0];
        var dy = pts[i][1] - pts[i - 1][1];
        var len = Math.sqrt(dx * dx + dy * dy);
        if (!len) continue;
        while (acc <= len) {
          var x = pts[i - 1][0] + (dx * acc) / len;
          var y = pts[i - 1][1] + (dy * acc) / len;
          if (x > -10 && x < s.w + 10 && y > -10 && y < s.h + 10) {
            ctx.save();
            ctx.translate(x, y);
            ctx.rotate(Math.atan2(dy, dx));
            ctx.beginPath();
            ctx.moveTo(-4, -5);
            ctx.lineTo(3, 0);
            ctx.lineTo(-4, 5);
            ctx.lineWidth = 5;
            ctx.strokeStyle = casing;
            ctx.stroke();
            ctx.lineWidth = 2.4;
            ctx.strokeStyle = colour;
            ctx.stroke();
            ctx.restore();
          }
          acc += spacing;
        }
        acc -= len;
      }
    }

    /** A numbered map pin whose tip sits on the stop. Returns the centre of its head. */
    function drawPin(ctx, x, y, colour, casing, text, big) {
      var r = big ? 12.5 : 11;
      var hy = y - r - 7;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.arc(x, hy, r, Math.PI * 0.82, Math.PI * 0.18, false);
      ctx.closePath();
      ctx.fillStyle = colour;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = casing;
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(x, hy, r - 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#10160f';
      ctx.fillText(text, x, hy + 0.5);
      return [x, hy];
    }

    function drawOverlay(ctx, s, colours) {
      var d = state.data;
      // congestion halos under the routes: heavy legs red, moderate legs amber
      var jam = { heavy: cssVar('--danger', '#ff8a7a'), moderate: cssVar('--amber', '#f2c14e') };
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.setLineDash([]);
      for (var hr = 0; hr < d.routes.length; hr++) {
        var hroute = d.routes[hr];
        if (!hroute.legs || !hroute.legs.length) continue;
        var parts = legPaths(hroute);
        for (var lg = 0; lg < parts.length && lg < hroute.legs.length; lg++) {
          var level = hroute.legs[lg];
          if (level !== 'heavy' && level !== 'moderate') continue;
          ctx.globalAlpha = level === 'heavy' ? 0.6 : 0.4;
          ctx.strokeStyle = jam[level];
          ctx.lineWidth = level === 'heavy' ? 14 : 11;
          polyline(ctx, parts[lg], false);
        }
      }
      ctx.globalAlpha = 1;
      // routes: a casing under each coloured line, then direction chevrons on top
      for (var r = 0; r < d.routes.length; r++) {
        var route = d.routes[r];
        var path = routePath(route);
        var colour = cssVar('--c' + (r % 10), '#52e3a4');
        var faint = Boolean(route.pending || d.pending);
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.globalAlpha = faint ? 0.5 : 1;
        ctx.setLineDash(faint ? [3, 7] : route.dashed ? [7, 6] : []);
        ctx.strokeStyle = colours.casing;
        ctx.lineWidth = faint ? 4 : 7;
        polyline(ctx, path, false);
        ctx.strokeStyle = colour;
        ctx.lineWidth = faint ? 2 : 4;
        polyline(ctx, path, false);
        ctx.setLineDash([]);
        if (!faint) drawChevrons(ctx, path, colour, colours.casing, s);
      }
      ctx.globalAlpha = 1;
      ctx.setLineDash([]);
      // stop pins, numbered by their stop id
      var owner = {};
      for (var q = 0; q < d.routes.length; q++) for (var j = 0; j < d.routes[q].indices.length; j++) owner[d.routes[q].indices[j]] = q;
      ctx.font = '700 11px ' + colours.mono;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      state.heads = [];
      for (var i = 0; i < d.stops.length; i++) {
        var st = d.stops[i];
        var w = world(st);
        var p = toScreen(w[0], w[1]);
        var col = owner[i] === undefined ? colours.city : cssVar('--c' + (owner[i] % 10), '#52e3a4');
        state.heads[i] = drawPin(ctx, p[0], p[1], col, colours.casing, String(st.id), i === state.hover);
      }
      // depot badge
      var dw = world(d.depot);
      var dp = toScreen(dw[0], dw[1]);
      var depotText = (d.labels && d.labels.depot) || 'DEPO';
      ctx.font = '700 11.5px ' + colours.sans;
      var bw = ctx.measureText(depotText).width + 18;
      ctx.fillStyle = colours.accent;
      ctx.strokeStyle = colours.casing;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.rect(dp[0] - bw / 2, dp[1] - 12, bw, 24);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = colours.accentInk;
      ctx.fillText(depotText, dp[0], dp[1] + 0.5);
      // hover / tap information box
      if (state.hover >= 0 && d.stops[state.hover]) {
        var h = d.stops[state.hover];
        var head = state.heads[state.hover] || toScreen(world(h)[0], world(h)[1]);
        var lines = Array.isArray(h.tip) && h.tip.length ? h.tip : [h.id + '  ' + (h.label || '') + (h.demand !== undefined ? '  (' + h.demand + ')' : '')];
        ctx.font = '500 12px ' + colours.sans;
        var tw = 0;
        for (var li = 0; li < lines.length; li++) tw = Math.max(tw, ctx.measureText(lines[li]).width);
        tw = Math.min(s.w - 8, tw + 18);
        var th = lines.length * 17 + 10;
        var bx = Math.max(4, Math.min(s.w - tw - 4, head[0] - tw / 2));
        var by = head[1] - th - 18 < 4 ? head[1] + 18 : head[1] - th - 18;
        ctx.fillStyle = colours.tipBg;
        ctx.strokeStyle = colours.tipLine;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.rect(bx, by, tw, th);
        ctx.fill();
        ctx.stroke();
        ctx.textAlign = 'left';
        for (var lj = 0; lj < lines.length; lj++) {
          ctx.fillStyle = lj === 0 ? colours.text : colours.city;
          ctx.font = (lj === 0 ? '600 12.5px ' : '500 12px ') + colours.sans;
          ctx.fillText(lines[lj], bx + 9, by + 13.5 + lj * 17, tw - 14);
        }
      }
    }

    function schedule() {
      if (!state.raf) state.raf = requestAnimationFrame(draw);
    }

    function zoomAt(f, sx, sy) {
      var lim = kLimits();
      var before = toWorld(sx, sy);
      state.k = Math.max(lim[0], Math.min(lim[1], state.k * f));
      var s = size();
      state.cx = before[0] - (sx - s.w / 2) / state.k;
      state.cy = before[1] - (sy - s.h / 2) / state.k;
      schedule();
    }

    function hitTest(sx, sy) {
      var d = state.data;
      if (!d) return -1;
      var best = -1;
      var bestD = 16;
      for (var i = 0; i < d.stops.length; i++) {
        var w = world(d.stops[i]);
        var base = toScreen(w[0], w[1]);
        var p = state.heads && state.heads[i] ? state.heads[i] : base;
        var dist = Math.min(Math.hypot(p[0] - sx, p[1] - sy), Math.hypot(base[0] - sx, base[1] - sy));
        if (dist < bestD) {
          bestD = dist;
          best = i;
        }
      }
      return best;
    }

    function local(ev) {
      var r = canvas.getBoundingClientRect();
      return [ev.clientX - r.left, ev.clientY - r.top];
    }

    // ---------------------------------------------------------- interaction
    canvas.addEventListener('wheel', function (ev) {
      if (!state.data) return;
      ev.preventDefault();
      var p = local(ev);
      zoomAt(Math.pow(1.0018, -ev.deltaY), p[0], p[1]);
    }, { passive: false });

    canvas.addEventListener('pointerdown', function (ev) {
      state.pointers[ev.pointerId] = local(ev);
      var count = Object.keys(state.pointers).length;
      state.down = count === 1 ? { id: ev.pointerId, x: state.pointers[ev.pointerId][0], y: state.pointers[ev.pointerId][1], moved: false } : null;
      try {
        canvas.setPointerCapture(ev.pointerId);
      } catch (e) {
        /* capture is optional */
      }
    });

    canvas.addEventListener('pointermove', function (ev) {
      var p = local(ev);
      var ids = Object.keys(state.pointers);
      if (ids.length === 2 && state.pointers[ev.pointerId]) {
        state.pointers[ev.pointerId] = p;
        var a = state.pointers[ids[0]];
        var b = state.pointers[ids[1]];
        var dist = Math.hypot(a[0] - b[0], a[1] - b[1]);
        if (state.lastPinch) zoomAt(dist / state.lastPinch, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
        state.lastPinch = dist;
        return;
      }
      var prev = state.pointers[ev.pointerId];
      if (prev) {
        if (state.down && state.down.id === ev.pointerId && Math.hypot(p[0] - state.down.x, p[1] - state.down.y) > 6) state.down.moved = true;
        state.cx -= (p[0] - prev[0]) / state.k;
        state.cy -= (p[1] - prev[1]) / state.k;
        state.pointers[ev.pointerId] = p;
        schedule();
        return;
      }
      var hit = hitTest(p[0], p[1]);
      if (hit !== state.hover) {
        state.hover = hit;
        schedule();
      }
      canvas.style.cursor = hit >= 0 ? 'pointer' : state.addMode ? 'crosshair' : 'grab';
    });

    function release(ev) {
      delete state.pointers[ev.pointerId];
      state.lastPinch = 0;
    }

    /** A click or tap that did not drag: add a stop in add mode, otherwise toggle the info box. */
    function click(ev) {
      var down = state.down;
      state.down = null;
      if (!down || down.id !== ev.pointerId || down.moved || !state.data) return;
      var p = local(ev);
      var hit = hitTest(p[0], p[1]);
      if (state.addMode && hit < 0 && state.data.geo && state.onPick) {
        var w = toWorld(p[0], p[1]);
        var ll = unmercator(w[0], w[1]);
        state.onPick(Math.round(ll[0] * 1e6) / 1e6, Math.round(ll[1] * 1e6) / 1e6);
        return;
      }
      if (hit !== state.hover) {
        state.hover = hit;
        schedule();
      }
    }
    canvas.addEventListener('pointerup', function (ev) {
      click(ev);
      release(ev);
    });
    canvas.addEventListener('pointercancel', release);
    canvas.addEventListener('pointerleave', function (ev) {
      // touch pointers "leave" right after a tap: keep the tapped info box open
      if (ev.pointerType && ev.pointerType !== 'mouse') return;
      if (state.hover >= 0) {
        state.hover = -1;
        schedule();
      }
    });
    canvas.addEventListener('dblclick', function (ev) {
      var p = local(ev);
      zoomAt(2, p[0], p[1]);
    });
    canvas.addEventListener('keydown', function (ev) {
      var s = size();
      var step = 60 / state.k;
      if (ev.key === '+' || ev.key === '=') zoomAt(1.5, s.w / 2, s.h / 2);
      else if (ev.key === '-') zoomAt(1 / 1.5, s.w / 2, s.h / 2);
      else if (ev.key === 'ArrowLeft') state.cx -= step;
      else if (ev.key === 'ArrowRight') state.cx += step;
      else if (ev.key === 'ArrowUp') state.cy -= step;
      else if (ev.key === 'ArrowDown') state.cy += step;
      else if (ev.key === '0') state.fitted = false;
      else return;
      ev.preventDefault();
      schedule();
    });

    return {
      setData: function (data, keepView) {
        var geoChanged = !state.data || !data || state.data.geo !== data.geo;
        state.data = data;
        state.hover = -1;
        if (!keepView || geoChanged) state.fitted = false;
        draw();
      },
      setTiles: function (on) {
        state.tiles = Boolean(on);
        schedule();
      },
      setBasemap: function (mode) {
        state.basemap = mode === 'dark' ? 'dark' : 'light';
        schedule();
      },
      basemap: function () {
        return state.basemap;
      },
      setAddMode: function (on) {
        state.addMode = Boolean(on);
        canvas.style.cursor = state.addMode ? 'crosshair' : 'grab';
      },
      zoomBy: function (f) {
        var s = size();
        zoomAt(f, s.w / 2, s.h / 2);
      },
      reset: function () {
        state.fitted = false;
        draw();
      },
      draw: draw,
      view: function () {
        return { k: state.k, cx: state.cx, cy: state.cy, tiles: state.tiles, pendingTiles: state.pending, basemap: state.basemap, addMode: state.addMode };
      },
    };
  }

  window.QuboFleetMap = { create: create, mercator: mercator, unmercator: unmercator };
})();

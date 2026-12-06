# Changelog

All notable changes to QuboForge are listed here. The format follows Keep a Changelog; versions follow Semantic Versioning.

## [5.1.0] - 2026-12-06 - Industrial Edition

- Unified the full PQC lattice compiler, TR/EN lab, OpenQASM exports and NIST-scale projections with the industrial workspace; replaced the 2D toy with a link to the research-only `#pqc` panel. Added the Python lattice compiler and its tests.
- Integrated live `POST /api/pqc-audit`: public DNS validation and pinning, fixed TCP/443, hybrid TLS probes, certificate/HNDL evidence and four migration recipes, behind existing API/CORS/security headers and a dedicated PQC rate bucket.
- Extended hardware validation with the unchanged utility-scale/ZNE evidence under `utilityScaleAndZne`, six measured comparison rows across three QPUs and a separate 12q real-hardware ZNE display; embedded both evidence files in the offline bundle.
- Distinguished total unfilled area from the largest clean reusable remnant on the final marble slab, with independent geometry checks and blade clearance across defect-isolation boundaries.
- Retained all 205 existing test cases; expanded affected contract assertions for the added compiler/tab/evidence property and replaced the obsolete toy assertion with full PQC startup checks. Imported 13 PQC tests and added seven integration tests.

- Added browser-only slab photo overlays and mouse/touch defect drawing with clamped cm coordinates, synchronized inputs and live guillotine replanning, including editable recovery from impossible layouts.
- Added per-vehicle WhatsApp dispatch links with ordered stops, ETAs/windows, elapsed km/min totals and all Google Maps navigation segments; stale and invalid plans cannot be shared.
- Added versioned factory profiles via localStorage with session fallback and validated JSON import/export, preserving marble orders and fleet settings without photos, API keys or cached roads. Custom fleet departure times now survive result rendering.
- Added Turkish marble nesting with real blade/trim geometry, vein rotation locks, defect exclusion, multi-slab SVG, mm-based R12 DXF and printable foreman sheets.
- Added zero-dependency real XLSX ZIP/DEFLATE/XML imports alongside CSV/TSV drag/drop and templates in marble, cutting and routing.
- Added same-day fleet delivery windows, waiting/service time and traffic-dependent fuel economics; one to five vehicles with kg capacity. Invalid schedules or fleet overflow disable dispatch exports.
- Changed opening fleet objective to total TL cost with a reproducible, explicitly labelled coordinate-based Istanbul/midday estimate tested to strictly reduce km, minutes and TL. Explicit subsequent solves retain existing live road refresh.
- Separated business and research workspaces, removed the duplicate studio top header, added commercial landing links and a small educational 2D PQC lattice geometry view.
- Integrated recorded IBM Heron r2 evidence from the canonical JSON into the offline bundle and a read-only refresh endpoint; job `dcacc306hquc73a7a3ag`, 20,480 shots. Updated Microgrant documentation with raw versus hybrid results.
- Added independent geometry, DXF, XLSX corruption/DEFLATE, delivery-window, default ROI, HTTP and synthetic DOM startup tests.

## [0.4.0] - 2026-12-03 - real-road routing by default and a simpler fleet studio

### Changed

- **Real roads by default** (`web/app.js`): served over http(s), every real-map solve (opening the tab, a recipe, adding / removing / moving stops, objective or departure changes, the "Compute the route" button) first draws a quick plan, then automatically calls `POST /api/route-matrix` (OSRM or Google km + minutes), solves again on that matrix and fetches the street, motorway and bridge polylines of both plans with `skipMatrix: true`. Stale answers are dropped with a request counter (`roadReqSeq`). Under `file://` nothing is fetched and the estimate stays.
- **Road and traffic source bar**: an always-visible badge ("Road network: real roads (OpenStreetMap / OSRM)" or "Google Maps live traffic active") with a "Enter a Google Maps API key" button. The key is validated in the browser with the server rule, optionally kept in `sessionStorage` (never stored on the server) and triggers a redraw with Google live traffic and Google road geometry.
- **Fleet studio layout**: the studio opens on "Fleet and Courier Routing" (other tabs keep their ids and `#hash` addresses; order: fleet, cutting, shifts / loading / energy, quantum lab, noise / ZNE, academic benchmark); a 3-step strip; four big result cards (total road km, trip time, net gain over the classical order in km / min / %, fuel + driver cost in TL); per-vehicle step-by-step trip cards with leg km / time, arrival clock and a prominent "Open navigation in Google Maps" button; QUBO / dSB metrics, the side-by-side SVG plans and the route table moved into a collapsible "Advanced quantum / QUBO solver details" section.
- **Fleet map** (`web/assets/fleet-map.js`): light street map / dark map switch (the dark rendering no longer fully inverts the tiles, so street and district names stay legible), click-to-add-stop mode, direction chevrons along the routes, a labelled depot badge, numbered stop pins and a hover / tap box with name, load, vehicle and visit order; routes are drawn faint and dashed while the real road geometry is loading.

## [0.3.1] - 2026-12-02 - traffic-aware fleet routing

### Added

- **Traffic model** (`src/compilers/traffic.mjs`, `python/quboforge/compilers/traffic.py`): departure profiles `free_flow`, `morning_rush` (08:30), `midday` (13:00), `evening_rush` (18:00), `night` (23:00) with directed Turkish corridor factors; legs are classed `free` / `moderate` (>= 1.25 x free flow) / `heavy` (>= 1.6 x).
- **CVRP objectives**: `optimizeBy` `distance` | `duration` | `cost` (fuel TL/km + driver TL/min). Every plan reports `durationMin`, `freeFlowMin`, `trafficDelayMin`, `estimatedCostTl`, `congestedLegs`; the result carries `savedMinutes`, `savedTl` and an `objective` block against the traffic-blind classical plan.
- **Map API**: `POST /api/route-matrix` accepts `trafficProfile` (and `departureTime`); Google Routes answers are `google-live` (duration vs staticDuration), OSRM / estimate answers get the corridor model.
- **Fleet studio** (`/studio/#cvrp`): "Optimization Objective" and "Departure and Traffic" selectors (TR / EN, line icons); KPI cards for total time (min), time saved (traffic advantage), estimated trip cost (TL) and the active objective; moderate and heavy legs are drawn as amber / red halos on the map canvas with a legend and traffic source.

## [0.3.0] - 2026-12-02 - real-map fleet routing, CNC exports, worker pool

### Added

- **CVRP on real maps** (`src/compilers/cvrp.mjs`, `python/quboforge/compilers/cvrp.py`): `normaliseInstance` accepts plane `{x, y}`, geographic `{lat, lng}` (haversine km, optional `roadFactor`, `TR_ROAD_FACTOR = 1.28`) and an explicit `distanceMatrix` ((n+1) x (n+1) km, asymmetric allowed) with an optional `durationMatrix` (minutes). Routes report `durationMin` and per-leg `legs`. New helpers: `haversineKm`, `estimateRoadMatrix`, `cvrpPresetInstance`, `googleMapsRouteUrls` (driving links, split at 9 waypoints), `dispatchRows` / `dispatchCsv` (Turkish Excel or English CSV), `searchGazetteer` / `foldTr` (offline industrial-zone gazetteer).
- **Turkish recipes** (`src/compilers/cvrp_presets.mjs`): Istanbul and Kocaeli OSB (Tuzla OSB depot + 18 stops), Ankara OSTİM and İvedik (14), İzmir Kemalpaşa and Aliağa (14), plus the academic 24-point grid. `roadTable` is `null` until `npm run fetch:roads` embeds a measured OSRM (or `--google`) table; meanwhile the studio uses the documented estimate.
- **Map API** (`server/maps.mjs`): `GET /api/map-config`, `POST /api/geocode` (Google Geocoding with a key, else Nominatim with User-Agent, 1.1 s spacing and an LRU cache, else the offline gazetteer), `POST /api/route-matrix` (Google Routes `computeRouteMatrix` / `computeRoutes`, else OSRM `table` / `route`, else haversine x 1.28; optional route geometry), `GET /api/map-tile/{z}/{x}/{y}.png` (OpenStreetMap tile proxy with LRU cache and a transparent fallback, so the CSP `img-src 'self' data:` stays closed). Keys sent by clients are used for one request and never cached, logged or echoed.
- **Fleet studio** (`/studio/#cvrp`): recipe picker (Istanbul opens by default), stop list with demands, address search, bulk CSV / address import, optional Google Maps API key drawer, "live road network" button, interactive canvas map (`web/assets/fleet-map.js`: zoom, pan, wheel, pinch, tiles over http, schematic coast and motorway base under `file://`), per-vehicle Google Maps links, dispatch CSV and printable driver sheet.
- **Cutting studio**: opens on the glass facade recipe (guillotine, 8 -> 7 sheets in the reference run); new CNC laser recipe `laser_steel_mix` (free mode, 3000 x 1500 mm steel); Excel / CSV paste and file import, sample CSV, **CNC `.dxf`** download (`src/exporters/dxf.mjs`: ASCII R12, layers `SHEET_BORDER`, `CUT_PARTS`, `LABELS`), printable foreman cutting sheet (`.html`) and plan JSON.
- **Server**: compute routes run in a `node:worker_threads` pool (`server/pool.mjs`, 2 workers, per-request timeout, queue limit); per-IP rate limit with `429` + `Retry-After`; `/api/health` reports the pool.
- **Social card**: `web/assets/og-card.png` (1200 x 630) rendered by `scripts/build-og-png.mjs` with `node:zlib` only (CRC-32 chunks, adaptive PNG filters); every page points `og:image` and `twitter:image` to it.
- **Tests**: `test/dxf_csv.test.mjs`, `test/cvrp_geo.test.mjs`, `test/maps_api.test.mjs` (injected fetch, no network), `test/pool.test.mjs`, `test/og_card.test.mjs`, `python/tests/test_v3.py`.

### Changed

- The home page ecosystem table becomes stacked cards at <= 680 px. The shift and energy page reads its hero numbers from `benchmarks/results.json` (via `web/bench-data.js`) once it exists.
- `npm run build` and `npm test` also render the social card. Version 0.3.0 everywhere; tests read the version instead of hard-coding it.

### Fixed

- `web/quboforge.bundle.js` of 0.2.0 had 131 broken declarations (`functionname(` without a space), so the studio could not start from the bundle; the bundle is repaired and `test/bundle.test.mjs` now guards against it.
- `web/assets/site.js` clamps the hero frame index and the animation progress (`Math.max(0, ...)`), so a VSync timestamp earlier than the start time can no longer produce a negative frame.

## [0.2.0] - 2026-12-02 - quantum.o2io.com.tr web platform

### Added

- **Public site** served by the same zero-dependency `server.mjs`: home page (`/`) with a live dSB phase-space canvas and in-browser solve, install box, six benchmark cards read from `benchmarks/results.json` (via `web/bench-data.js`), ecosystem matrix and consulting call; `/docs/` (JavaScript ESM and bundle, Python + NumPy, CLI and IBM Heron r2, OpenQASM 3.0 and Mitiq ZNE, ten JSON API endpoints with curl / fetch / Python samples); `/research/` (MathML equations, benchmark methodology, CITATION.cff and BibTeX copy boxes, roadmap); four SEO pages with canonical URLs, OpenGraph and `SoftwareApplication`, `SoftwareSourceCode`, `FAQPage` and `BreadcrumbList` JSON-LD; `sitemap.xml`, `robots.txt`, `404.html`.
- **TR / EN** on every page (both languages in the markup, `html[lang]` selects one; preference shared with the studio), dark and light theme, `?lang=en` links for search engines.
- **Studio at `/studio/`** (`web/studio/index.html`) with the site bar; still opens from `file://`.
- **Server routing**: folder URLs resolve to `index.html`, folder URLs without a trailing slash are redirected (301), unknown paths return `web/404.html` with status 404; `/api/health` lists the site pages.
- `test/site.test.mjs` (routes, metadata, JSON-LD, bilingual pairs, links and anchors, sitemap, benchmark-card filler) and `test/roster_plan.test.mjs`; `kontrol/check-web.mjs` now covers the site pages as well as the studio.

### Fixed

- **Roster plans lost their assignment list.** `planOf` (JavaScript) and `_plan` (Python) spread `evaluateRoster` / `evaluate_roster` after the list, so the `assignments` count overwrote the list; the safeguard then called `repairRoster` on a number. The evaluation is now spread first and the list is kept next to `assignmentCount` / `assignment_count`.
- **Studio HTML comment** no longer contains the literal `type` attribute string that the bundle test searches for.

### Fixed (phase 1 audit)

- **Web lab from `file://`.** Browsers block `<script type="module">` imports from `file://` URLs, so a double-clicked `web/index.html` loaded but no button worked. `scripts/build-bundle.mjs` (zero dependencies) now packs `src/**`, `web/i18n.js` and `web/app.js` into one classic IIFE script, `web/quboforge.bundle.js`, which the page loads with `<script defer src="./quboforge.bundle.js">`. Benchmark results reach the `file://` page through `web/bench-data.js` instead of `fetch()`. `npm test` rebuilds the bundle first and a test fails if it is stale.
- **Cutting studio: unused full-height column.** Shelf strips could not use the roughly 800 x 2100 mm column beside 1996 mm doors on a 2800 x 2100 mm MDF sheet. The pattern pool now also contains guillotine free-rectangle splitting with six split rules (including the vertical split that keeps that column whole), 2-stage and 3-stage guillotine strip packing in both orientations, Maximal-Rectangles (BSSF, BAF, BLSF, bottom-left) for the free cut mode, and a tail-sheet repack. A regression test reproduces the door case (two FFD sheets, one QuboForge sheet).
- **Clipped four-digit inputs.** The order list in the ~310 px side panel is now a list of two-row cards (label row, then width / height / quantity / rotation). `kontrol/check-web.mjs` asserts `input.scrollWidth <= input.clientWidth + 2` for every visible number and text input on every tab.
- **Python simulated bifurcation speed.** `simulated_bifurcation(..., backend="auto" | "pure" | "numpy")` advances all M trajectories as an (M, N) matrix when NumPy is installed. NumPy stays optional; the pure backend is unchanged.

### Added

- `cutMode: 'guillotine' | 'free'` for the cutting compiler, an independent guillotine-cuttability check in `validatePlan`, and per-family best results (`result.families`).
- `src/noise_mitigation.mjs` and `python/quboforge/mitiq_bridge.py`: exact density-matrix QAOA with depolarizing gate noise and readout error, unitary gate folding (scale factors 1, 3, 5), Richardson and linear zero-noise extrapolation; optional real Mitiq pipeline (`run_with_mitiq`) through Cirq. Web tab "Noise and ZNE".
- `python/quboforge/ibm_runtime.py`: IBM Quantum Heron r2 runner (Qiskit transpilation, SamplerV2, `IBM_QUANTUM_TOKEN`) and a `--dry-run` mode that rewrites the circuit into the native gate set {rz, sx, x, cz}, verifies the rewrite and samples it under assumed Heron-class noise.
- `python/quboforge/ecosystem.py`: dimod BQM, Cirq and Qiskit bridges and the OpenQASM 3.0 emitter; optional packages are imported lazily.
- Three industrial compilers in JavaScript and Python, each with a classical baseline, an independent validator and a web view under "Industry Packs":
  - `shift_rostering`: coverage, one shift per day, 11-hour minimum rest, personal maxima, days off, night preferences, workload fairness.
  - `bin_packing_3d`: extreme-point 3D container loading with rotation rules, base support and weight limits, exact-cover QUBO, zero-intersection checker.
  - `energy_arbitrage`: rooftop PV, three-rate tariff, battery and shiftable production batches; convex surrogate QUBO, exact-cost decoding and local search.
- HTTP endpoints `POST /api/roster`, `/api/load-3d`, `/api/energy`, `/api/zne`.
- Benchmarks for all three cutting presets, rostering, 3D loading, energy arbitrage and ZNE; `web/bench-data.js` for the offline page.
- Playwright check over `http://` and `file://`, desktop and mobile, TR and EN (eight passes, six tabs).
- `CITATION.cff`, `.zenodo.json`, `CHANGELOG.md`, `.github/workflows/ci.yml`, `grant/MULTI_GRANT_AND_HPC_PLAYBOOK.md`.

### Changed

- Version 0.2.0 in `package.json`, `pyproject.toml`, `src/index.mjs` and `python/quboforge/__init__.py`.
- `buildCoverQubo` accepts an optional per-pattern cost and any object with a `demand` vector, so the 3D loader reuses it.
- Python optional extras: `numpy`, `mitiq`, `ibm`, `dwave`, `qiskit`, `pennylane`, `all`.

## [0.1.0] - 2026-12-01

- First public version: QUBO / Ising conversion and file formats, dSB / bSB, classical baselines, OpenQASM 3.0 QAOA bridge with statevector and gate-level simulators, Qiskit and PennyLane exporters, 2D cutting-stock and CVRP compilers, web lab, benchmark runner, JavaScript and Python implementations.

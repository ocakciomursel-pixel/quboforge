<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="web/assets/brand/horizontal-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="web/assets/brand/horizontal-light.svg">
    <img alt="QuboForge" src="web/assets/brand/horizontal-dark.svg" width="380">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/ocakciomursel-pixel/quboforge/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/ocakciomursel-pixel/quboforge/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/ocakciomursel-pixel/quboforge/releases/tag/v5.1.0"><img alt="Release v5.1.0" src="https://img.shields.io/badge/release-v5.1.0-0f766e"></a>
  <a href="https://quboforge.com"><img alt="Live Studio" src="https://img.shields.io/badge/live-quboforge.com-1d4ed8"></a>
  <a href="LICENSE"><img alt="License Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-334155"></a>
</p>

# QuboForge v5.1 Industrial Edition

Quantum-inspired combinatorial optimisation, post-quantum cryptography (PQC) lattice benchmarking, and real IBM Quantum Heron r2 bridge by **o2io**. Version **5.1.0** — live at [quboforge.com](https://quboforge.com).

## Verified Real-Hardware Quantum Runs (3 × 156-Qubit IBM Heron r2 QPUs)

All real-hardware execution results, circuit statistics, and reproducible runner scripts are committed directly in [`benchmarks/ibm-heron-r2-2026-12-06/`](benchmarks/ibm-heron-r2-2026-12-06/) and documented with full methodological caveats in [`docs/IBM_HERON_R2_VALIDATION.md`](docs/IBM_HERON_R2_VALIDATION.md) and [`docs/UNIFIED_RELEASE_2026-12-06.md`](docs/UNIFIED_RELEASE_2026-12-06.md).

| IBM QPU (156q Heron r2) | Official IBM Job ID | Experiment | Recorded Result | Evidence File |
| --- | --- | --- | --- | --- |
| `ibm_kingston` | `dcacc306hquc73a7a3ag` | 16q & 20q QAOA (p=2) + 8 Bell pairs (20,480 shots) | +32.98% / +33.62% vs random; 148 & 6 raw exact optimum hits; 100% hybrid-refined best; 97.72% mean / 98.88% peak Bell fidelity; 0.99923 entropy/bit | [`quboforge_ibm_heron_r2_results.json`](benchmarks/ibm-heron-r2-2026-12-06/quboforge_ibm_heron_r2_results.json) |
| `ibm_fez` | `dcafqkq47qes73bl10ug` | 40q & 60q utility-scale QAOA + 12q hardware ZNE | Hardware ZNE `1x → 3x → 5x`: raw `9.7515 → 9.3252 → 8.4224`, linear zero-noise estimate `10.1632` (`+0.4117` cut-score gain) | [`quboforge_utility_scale_zne_results.json`](benchmarks/ibm-heron-r2-2026-12-06/quboforge_utility_scale_zne_results.json) |
| `ibm_marrakesh` | `dcafql4aia7s73er9pvg` | 40q & 60q utility-scale QAOA | Cross-QPU utility-scale validation on 156-qubit Heron r2 topology | [`quboforge_utility_scale_zne_results.json`](benchmarks/ibm-heron-r2-2026-12-06/quboforge_utility_scale_zne_results.json) |
| `ibm_kingston` | `dcafuakaia7s73er9v4g` | 11q PQC Lattice SVP (Goldstein-Mayer, Ajtai SIS, Primal q-ary LWE) | 4,096 shots each; **78 / 174 / 164** raw exact shortest-vector hits matching exact box optimum on all 3 lattice families | [`quboforge_pqc_lattice_ibm_results.json`](benchmarks/ibm-heron-r2-2026-12-06/quboforge_pqc_lattice_ibm_results.json) |

**Automated Test Suite & Reproducibility:** **225/225** JavaScript tests (`npm test`, Node 18/20/22/24), **70/70** Python tests (`unittest`, Python 3.10–3.13, 3 optional-dependency skips), **live TLS `X25519MLKEM768` PQC audit** tests, and deterministic classical benchmark suite (`benchmarks/run.mjs` → [`benchmarks/results.json`](benchmarks/results.json)).

QuboForge solves QUBO / Ising problems with **discrete and ballistic simulated bifurcation (dSB / bSB)**, compares them against classical baselines on identical instances, and bridges the same problem to gate-model quantum computing: it emits **OpenQASM 3.0 QAOA circuits**, simulates them exactly, runs them under **depolarizing noise with gate folding and Richardson zero-noise extrapolation** (with a Mitiq bridge), and rehearses or submits them for **IBM Quantum Heron r2** processors. **Five industrial compilers** turn real planning problems into QUBOs and decode the answers back into plans that an independent validator checks.

- Zero mandatory dependencies. The JavaScript core is a set of ES modules that run unchanged in Node.js (18 or newer) and in the browser; `web/quboforge.bundle.js` packs the same code into one classic script so the web lab also opens with a double click (`file://`). A pure-Python package mirrors the API; NumPy, Mitiq, Cirq, Qiskit and dimod are optional and imported lazily.
- Deterministic. Every stochastic routine takes a seed; benchmark objective values are reproducible.
- Honest numbers. Benchmark tables are written by a script from measured values. Hardware evidence is separately sourced from its recorded IBM job JSON; the UI reads those values directly.
- Licence: Apache-2.0.

## v5.1 Industrial Edition

The unified 2026-12-06 release adds the full **PQC & Lattice Lab** at `/studio/#pqc`: Goldstein–Mayer, Ajtai and primal q-ary LWE bases, bounded SVP QUBO compilation, dSB/bSB/SA/Tabu/QAOA versus exact LLL, OpenQASM 3.0 export, and ML-KEM/ML-DSA model-size projections. The sixth registered compiler is `qf.latticeSvp`; the five existing industrial compilers remain available. The lattice compiler is also included in Python.

**Live TLS audit:** run `npm start`, then use the domain form or `POST /api/pqc-audit` with `{"domain":"example.com"}`. The server pins validated public DNS addresses to TCP/443, preserves SNI, checks TLS/certificate evidence and hybrid ML-KEM negotiation, and returns the readiness score, HNDL assessment and Nginx/Caddy/Node/Cloudflare recipes. Scans share the global API/CORS/security controls and have a separate `RATE_LIMIT_PQC` bucket (12/min by default). Actual group probing depends on the Node/OpenSSL runtime. Offline files keep the lattice lab and recorded hardware data; live scans require the server.

**Recorded three-QPU evidence:** `/api/hardware-validation` preserves every existing Kingston key and adds `utilityScaleAndZne`. The IBM Heron r2 tab and offline bundle include Fez/Marrakesh 40q/60q results, traceable job IDs, and the separate Fez 12q hardware ZNE `1x → 3x → 5x` experiment. The `+0.4117` gain is a linear extrapolated cut-score increase over 1x, not a percentage or a 40q/60q mitigation result. Reloading evidence does not submit QPU jobs.

**Marble KPIs:** total unfilled/waste percentage remains comparable to prior releases; the reusable-stock card separately reports the largest clean remaining rectangle on the final slab in m² and cm. Kerf, trim and defect clearance are excluded. Net slab savings still show TL and the saved purchased area.

See [unified release verification](docs/UNIFIED_RELEASE_2026-12-06.md) for test results and source integrity evidence.

The studio now separates **İşletme / Fabrika Modu** (default) from **Ar-Ge & Kuantum Lab**, with one top bar. The commercial workspace contains Marble Slab Nesting, sheet/metal/furniture/glass cutting, traffic-aware fleet routing and factory shift planning.

- **Marble** (`qf.marble.solveMarble`): four Turkish stone presets; cm geometry, 4–6 mm blade kerf, default 20 mm edge trim, global/per-piece vein rotation locks, strict rectangular defect exclusion and multi-slab guillotine nesting. SVG inspection, valid mm-based R12 DXF and printable foreman sheets. Savings compare identical orders against input-order first-fit cutting, including the same blade, trim and defects. This 2D planner does not model block-to-slab sawing or continuous bookmatching.
- **Fleet**: frozen Istanbul opening recipe defaults to **En Düşük Toplam Maliyet (TL)** / midday and strictly improves km, driving minutes and TL against the actual classical nearest-neighbour order. The first load uses the documented coordinate-based estimate (Haversine ×1.28, 40 km/h free-flow plus midday traffic), explicitly labelled as an estimate; subsequent requested solves can fetch real road tables. One to five vehicles, kg capacity, same-day delivery windows, service/waiting time, directed traffic profiles, traffic-dependent fuel estimates, dispatch CSV, driver HTML and Google Maps links. Infeasible plans are labelled and exports disabled. New inputs are not promised positive savings.
- **Factory imports**: real CSV, TSV and XLSX file selection or drag/drop, plus sample templates in all three cutting/routing tools. The zero-dependency ZIP/DEFLATE/XML reader supports shared/inline strings, sparse cells, Excel times and cached formula values; no CDN or formula execution.
- **Hardware evidence**: actual `ibm_kingston` 156-qubit IBM Heron r2 job **`dcacc306hquc73a7a3ag`**, **20,480 shots** (five circuits × 4,096). At p=2: **16q +32.98% vs random / 148 raw optimum hits**, **20q weighted +33.62% / 6 raw optimum hits in 2²⁰ states**. Best hybrid-refined result: **100.0% optimum**. Eight Bell pairs: **97.72% mean / 98.88% peak fidelity**, **0.99923 Shannon entropy per bit**. These are recorded measurements, not continuous telemetry; hybrid refinement is distinct from raw QPU performance. See [hardware evidence and limitations](docs/IBM_HERON_R2_VALIDATION.md).

Run `npm start` and open `/studio/`. `npm test` builds and tests the same browser code. Full Turkish instructions, units, financial assumptions and importer limits: [industrial user guide](docs/INDUSTRIAL_V5_1.md). New marble, spreadsheet and delivery-window features currently target the JavaScript/browser runtime; the existing Python runtime remains at its previous feature level.

## What is new in 0.4.0

Real-road fleet routing by default: when the studio is served over http(s), every fleet plan is automatically re-solved on the OSRM (or, with a Google Maps key, Google live-traffic) road matrix and drawn along the real streets, motorways and bridges; routes no longer cut straight across buildings or the Bosphorus. The studio opens on the fleet tab with a 3-step strip, a road / traffic source bar with a Google key button, four plain-language result cards, per-vehicle trip cards with one-click Google Maps navigation, a light / dark street map switch, click-to-add stops and direction arrows. Solver internals moved to an "Advanced" section. See `CHANGELOG.md`.

## What is new in 0.3.1

Traffic-aware fleet routing: `solveCvrp(instance, { optimizeBy: 'distance' | 'duration' | 'cost', trafficProfile: 'free_flow' | 'morning_rush' | 'midday' | 'evening_rush' | 'night' })`. Plans report `durationMin`, `trafficDelayMin`, `estimatedCostTl` and per-leg congestion; results report `savedMinutes` and `savedTl` against the traffic-blind classical plan. The studio fleet tab has objective and departure selectors, time / time-saved / trip-cost KPI cards and congestion halos on the map. See `CHANGELOG.md`.

## What is new in 0.3.0

| Area | Change |
| --- | --- |
| Fleet routing | `lat`/`lng` (haversine), asymmetric `distanceMatrix` and `durationMatrix` in JS and Python; 2-opt uses the exact directed length change |
| Real maps | Istanbul / Kocaeli, Ankara and İzmir recipes; `/api/geocode`, `/api/route-matrix`, `/api/map-tile`, `/api/map-config` (Google Maps with a key, else OSM / OSRM, else haversine x 1.28) |
| Driver output | Google Maps link per vehicle (split at 9 waypoints), dispatch CSV, printable driver sheet |
| Cutting | Glass facade opens first, CNC laser recipe, Excel / CSV import, ASCII R12 `.dxf`, foreman sheet, plan JSON |
| Server | `node:worker_threads` solver pool with timeouts, per-IP rate limit (429) |
| Site | 1200 x 630 `og-card.png` built with `node:zlib`, mobile ecosystem cards, measured numbers on the shift / energy page |

Map API (all JSON; keys sent by a client are never stored):

```
GET  /api/map-config
POST /api/geocode       { "query": "İkitelli OSB Başakşehir", "country": "tr", "apiKey": "optional" }
POST /api/route-matrix  { "points": [{ "lat": 40.88, "lng": 29.37 }, ...], "apiKey": "optional", "routes": [[0, 3, 1, 0]], "skipMatrix": false }
GET  /api/map-tile/{z}/{x}/{y}.png
```

Environment: `GOOGLE_MAPS_API_KEY`, `OSRM_URL`, `NOMINATIM_URL`, `NOMINATIM_EMAIL`, `MAP_TILE_URL`, `QUBOFORGE_WORKERS` (default 2), `QUBOFORGE_TASK_TIMEOUT_MS` (default 60000), `RATE_LIMIT_COMPUTE` / `RATE_LIMIT_MAPS` / `RATE_LIMIT_TILES` / `RATE_LIMIT_OTHER` (additional per-category limits), `TRUST_PROXY=1` behind a trusted reverse proxy that overwrites `X-Forwarded-For`. `npm run fetch:roads` embeds measured OSRM road tables into the Turkish recipes (network needed).

API security: `API_RATE_LIMIT_PER_MIN` defaults to **60 requests per IP across all `/api/*` routes** in a sliding 60-second window. `0` bypasses all rate limits for load tests. A blocked request returns HTTP 429, `Retry-After` (seconds) and `{ "error": "rate_limit_exceeded", "retryAfterSec": 60 }` (the delay reflects the remaining window; category limits also include `bucket`). JSON bodies are limited to **65,536 bytes**, including chunked uploads; larger bodies return HTTP 413. All responses include content-type sniffing, framing, referrer and permissions protections.

CORS permits `https://quboforge.com`, `http://localhost` and `http://127.0.0.1` on any port, and the request's same origin. Add exact origins with `ALLOWED_ORIGINS=https://factory.example,https://erp.example` (comma or whitespace separated; no wildcards). Trusted origins receive preflight support; untrusted cross-origin POSTs receive HTTP 403. Requests without an Origin header remain available to CLI/API clients. The complete Apache-2.0 studio remains free and requires no login; enterprise deployment, ERP/CNC integration, cloud and SLA services are optional contact-based offerings.

## What was new in 0.2.0

| Area | Change |
| --- | --- |
| Web lab | Works from `file://`: classic deferred bundle instead of `type="module"`; benchmark data via `web/bench-data.js` instead of `fetch()` |
| Cutting | Guillotine free-rectangle splitting with six split rules, 2/3-stage guillotine strips in both orientations, Maximal-Rectangles (free cut mode), tail-sheet repack, guillotine-cuttability validator, `cutMode` |
| Cutting UI | Order parts as two-row cards; the web check fails if any input clips its value |
| Python SB | `backend="auto" \| "pure" \| "numpy"`: all trajectories as one (M, N) matrix when NumPy is installed |
| Noise | Exact density-matrix QAOA, depolarizing gate noise, gate folding (1, 3, 5), Richardson / linear ZNE, optional Mitiq pipeline |
| Hardware | IBM Heron r2 runner (`IBM_QUANTUM_TOKEN`) and a `--dry-run` that rewrites to {rz, sx, x, cz} and samples under assumed noise |
| Ecosystem | dimod BQM, Cirq and Qiskit circuit bridges |
| Compilers | `shift_rostering`, `bin_packing_3d`, `energy_arbitrage` (JavaScript, Python, web tab, API, tests, benchmarks) |
| Release | `CHANGELOG.md`, `CITATION.cff`, `.zenodo.json`, GitHub Actions CI, PyPI / npm metadata |

## Architecture

```
          compilers/ (JS + Python)                                 quantum_bridge / noise_mitigation
   +----------------------------+                         +--------------------------------------+
   | cutting_stock   (2D)       |                         | OpenQASM 3.0 QAOA emitter            |
   | cvrp            (fleet)    |--+                  +-->| statevector QAOA (n <= 14)           |--> .qasm, Qiskit, Cirq
   | shift_rostering (staff)    |  |                  |   | density matrix + depolarizing noise  |--> ZNE (Richardson, Mitiq)
   | bin_packing_3d  (loading)  |  |                  |   | IBM Heron r2 runner / dry run        |--> SamplerV2 counts
   | energy_arbitrage(PV, BESS) |  v                  |   +--------------------------------------+
   +----------------------------+  +--------------+   |
   | DIMACS / Gset / QPLIB      |->| qubo_ising   |---+   +--------------------------------------+
   | dimod BQM / {(i, j): w}    |  | QUBO<->Ising |------>| sb         dSB / bSB (+ NumPy batch) |--> spins, energy,
   +----------------------------+  +--------------+   +-->| baselines  SA / tabu / greedy / exact|    trajectories
                                                          +--------------------------------------+
```

| Path | Content |
| --- | --- |
| `src/` | JavaScript core (ES modules, no dependencies) |
| `src/compilers/` | `cutting_stock`, `cvrp`, `shift_rostering`, `bin_packing_3d`, `energy_arbitrage` |
| `src/noise_mitigation.mjs` | Density-matrix noise model, gate folding, Richardson / linear ZNE |
| `python/quboforge/` | Pure-Python package with the same modules plus `mitiq_bridge`, `ibm_runtime`, `ecosystem` |
| `scripts/build-bundle.mjs` | Zero-dependency bundler that writes `web/quboforge.bundle.js` |
| `test/`, `python/tests/` | `node --test` and `unittest` suites |
| `benchmarks/` | Reproducible benchmark runner and its generated outputs |
| `web/`, `server.mjs` | quboforge.com site, the interactive studio (`web/studio/`, TR / EN, six tabs) and a zero-dependency HTTP server |
| `kontrol/` | Playwright check script (http + file, desktop + mobile, TR + EN), screenshots and report |
| `benchmarks/ibm-heron-r2-2026-12-06/` | Recorded real-hardware IBM Quantum Heron r2 JSON evidence (`ibm_kingston`, `ibm_fez`, `ibm_marrakesh`) and reproducible runner script |
| `docs/` | Hardware validation report (`IBM_HERON_R2_VALIDATION.md`), unified verification log (`UNIFIED_RELEASE_2026-12-06.md`), and industrial guide |

## Mathematical formulation

**Models.** With binary `x_i in {0, 1}` and spins `s_i in {-1, +1}`, linked by `x_i = (1 + s_i) / 2`:

```
E_QUBO(x)  = x^T Q x + c
E_Ising(s) = -1/2 s^T J s - h^T s + offset
```

With `S = (Q + Q^T) / 2` the exact conversion is `J_ij = -S_ij / 2` (`i != j`), `h_i = -1/2 sum_j S_ij`, `offset = c + 1/4 sum_ij S_ij + 1/4 sum_i S_ii`; the tests check `|E_QUBO(x) - E_Ising(s)| < 1e-9`.

**Simulated bifurcation** (Goto et al., Science Advances 2019 and 2021), symplectic Euler with perfectly inelastic walls:

```
y_i <- y_i + [ -(a0 - a(t)) x_i + c0 (f_i(x) + h_i) ] dt
x_i <- x_i + a0 y_i dt
|x_i| > 1  =>  x_i = sgn(x_i),  y_i = 0
bSB: f_i(x) = sum_j J_ij x_j        dSB: f_i(x) = sum_j J_ij sgn(x_j)
```

`c0 = 0.5 a0 / (sqrt(N) sigma_J)`, capped by the linear stability bound `0.6 (4 / (a0 dt^2) - a0) / rho(J)` for penalty-heavy QUBOs. The Python NumPy backend stores the M trajectories as rows of an (M, N) matrix `X` and computes all fields with one product `F = sgn(X) J^T + h` per step; initial conditions come from the same seeded generator as the pure backend.

**QAOA bridge.** `H_C = sum_{i<j} (-J_ij) Z_i Z_j + sum_i h_i Z_i + offset`, each `ZZ` term as `cx; rz(2 gamma w_ij); cx`, mixer `rx(2 beta)`. Exact statevector up to 14 qubits; an independent gate-level simulator executes the emitted OpenQASM text.

**Noise and zero-noise extrapolation.** The circuit runs on an exact density matrix (8 qubits in JavaScript, 7 in pure Python). After each 1-qubit gate `rho -> (1 - 4 p1 / 3) rho + (4 p1 / 3) Tr_q(rho) (x) I / 2`, after each 2-qubit gate `rho -> (1 - 16 p2 / 15) rho + (16 p2 / 15) Tr_ab(rho) (x) I / 4` (the uniform Pauli channel with total error probability `p1`, `p2`), plus optional symmetric readout error. Gate folding `G -> G (G^dagger G)^k` scales the noise by `lambda = 2k + 1`; Richardson extrapolation gives `E(0) = sum_k E(lambda_k) prod_{j != k} lambda_j / (lambda_j - lambda_k)`. Results are deterministic (no shot noise). `run_with_mitiq` repeats the experiment through `mitiq.zne.execute_with_zne` with `RichardsonFactory` and `fold_gates_at_random` on a Cirq circuit with the same channels.

**Cutting-stock QUBO.** `H = alpha * sum_p x_p + lambda * sum_k ( sum_p A_kp x_p - d_k )^2` over a pattern pool built from shelf FFD, guillotine free-rectangle splitting (BAF / BSSF / BLSF x SLAS / LLAS / SAS / LAS / MAXAS / MINAS), 2/3-stage guillotine strips (horizontal or full-height vertical strips, columns, stacked parts with trim), Maximal-Rectangles (free mode only) and a tail repack. In guillotine mode `validatePlan` also proves that every sheet has a recursive edge-to-edge cut sequence.

**CVRP QUBO.** `H = A sum_i (sum_k x_ik - 1)^2 + B sum_k ((sum_i q_i x_ik [+ slack_k] - T) / C)^2 + D sum_k sum_{i<j} d_ij x_ik x_jk`, decoded with capacity repair and 2-opt.

**Shift rostering QUBO.** `x_eds = 1` if employee `e` works shift `s` on day `d`:

```
H = A sum_{d,s} (sum_e x_eds - r_ds)^2 + B sum_{e,d} sum_{s<s'} x_eds x_eds'
  + C sum_{e,d} sum_{(s,s') forbidden} x_eds x_e(d+1)s' + W sum_e (sum_{d,s} x_eds - T)^2 + P sum_avoided x_eds
```

A pair of shifts on consecutive days is forbidden when the rest between them is below `minRestHours` (11 h by default). Decoding removes every hard violation, fills open slots and levels the workload.

**3D loading.** Extreme-point packing (Crainic, Perboli, Tadei 2008) with orientation rules (`none`, `upright`, `all`), a base-support ratio and a weight limit generates container loads; the same exact-cover QUBO chooses which loads to ship. `validateLoad` checks counts, bounds, orientation, zero intersection volume, support and weight.

**Energy arbitrage.** `x_jt` (batch `j` starts at hour `t`), `c_h`, `d_h` (battery charge / discharge). With net grid power `g_h = base_h - pv_h + sum_j P_j run_jh + P_b (c_h - d_h)`:

```
H = sum_h [ pi_h g_h + rho_h g_h^2 ] + A_j (sum_t x_jt - 1)^2 + B sum_h c_h d_h + S (sum_h eta_c P_b c_h - P_b / eta_d d_h)^2
pi_h = (price_h + export) / 2,   rho_h = (price_h - export) / (4 G)
```

The quadratic term is a convex surrogate of the piecewise-linear import / export cost. Decoding keeps the state of charge within limits and ends it no lower than it started; an exact-cost local search polishes the result, and every reported cost is the exact cost.

## Quick start

JavaScript (Node 18 or newer, no install step):

```js
import * as qf from './src/index.mjs';

const ising = qf.maxCutToIsing(qf.randomRegularGraph(12, 3, 2026));
console.log(qf.solve(ising, { solver: 'dsb', seed: 1 }).energy);

const zne = qf.noise.zneQaoa(qf.maxCutToIsing(qf.randomRegularGraph(6, 3, 3)), { p: 1, p2: 0.01 });
console.log(zne.ideal, zne.noisy.map((r) => r.expectation), zne.zne.richardson);

const cut = qf.cuttingStock.solveCuttingStock(qf.cuttingStock.CUTTING_PRESETS.furniture_mdf);
console.log(cut.baseline.sheetCount, cut.optimized.sheetCount, cut.validation.optimized.nonGuillotine);

const roster = qf.shiftRostering.solveRoster(qf.shiftRostering.ROSTER_PRESETS.factory_3shift);
const load = qf.binPacking3d.solveLoad3d(qf.binPacking3d.LOAD_PRESETS.container_20ft);
const energy = qf.energyArbitrage.solveEnergy(qf.energyArbitrage.ENERGY_PRESETS.factory_ges);
```

Python (3.9 or newer, standard library only; extras are optional):

```python
import sys; sys.path.insert(0, "python")
import quboforge as qf

ising = qf.max_cut_to_ising(qf.random_regular_graph(12, 3, seed=2026))
print(qf.dsb(ising, seed=1, backend="auto")["energy"])     # NumPy batch kernel if installed

print(qf.zne_qaoa(qf.max_cut_to_ising(qf.random_regular_graph(4, 3, seed=1)), p2=0.02)["errors"])

from quboforge import ibm_runtime
print(ibm_runtime.dry_run(qf.max_cut_to_ising(qf.random_regular_graph(6, 3, seed=3)), shots=2000)["best_bitstring"])
```

```
pip install "quboforge[numpy]"     # NumPy backend for simulated bifurcation
pip install "quboforge[mitiq]"     # Mitiq + Cirq for run_with_mitiq
pip install "quboforge[ibm]"       # Qiskit + qiskit-ibm-runtime for Heron r2 hardware
pip install "quboforge[dwave]"     # dimod BQM bridge
```

IBM Quantum Heron r2:

```
python -m quboforge.ibm_runtime --dry-run --nodes 6 --p 1 --shots 4000
IBM_QUANTUM_TOKEN=<your key> python -m quboforge.ibm_runtime --backend ibm_kingston --nodes 10
```

The dry run uses assumed, typical Heron-class error rates (`HERON_ASSUMED_ERRORS`); they are not calibration data of any device, and layout / routing on the heavy-hex coupling map is only modelled in the hardware path (Qiskit transpiler). `IBM_QUANTUM_CHANNEL` and `IBM_QUANTUM_INSTANCE` can override the service channel and instance. Check the IBM Quantum Platform for the processors currently available to your account.

## Commands

| Command | What it does |
| --- | --- |
| `npm run build` | Writes `web/quboforge.bundle.js` from `src/` and `web/` (also run automatically before `npm test`) |
| `npm test` | Rebuilds the bundle, then runs `node --test test/*.test.mjs` |
| `npm run bench` | Runs the benchmark suite, writes `benchmarks/results.json`, `benchmarks/BENCHMARK_REPORT.md` and `web/bench-data.js`, refreshes the tables below |
| `npm start` | Serves the site and the studio at `http://localhost:8820` (`/`, `/studio/`, `/docs/`, `/research/`, four solution pages, JSON API) |
| open `web/studio/index.html` | The studio from disk (`file://`), no server needed |
| `npm run test:site` | Routes, SEO metadata, JSON-LD, TR/EN pairs, internal links, sitemap |
| `npm run check:web` | Playwright check: 7 site pages (desktop + mobile, TR + EN) and the studio (http + file, 1440x900 + 375x812, TR + EN, six tabs); screenshots and report in `kontrol/` |
| `python -m unittest discover -s python/tests` | Python test suite |
| `python python/benchmarks_py.py` | Python benchmark subset including pure versus NumPy kernels, writes `benchmarks/results_python.json` |
| `npm run verify` | Bundle, tests, benchmarks and web check in sequence |

## Benchmarks

Scenarios: Max-Cut on seeded `G(n, 0.5)` graphs (`N = 60`, `N = 120`); QAOA (`p = 1, 2, 3`) against dSB on 3-regular Max-Cut (`N = 10`, `N = 12`); the three cutting presets (68-part sheet-metal job in free cut mode, 74-part furniture MDF job and 51-pane glass facade job in guillotine mode); a 24-delivery, 4-vehicle routing job; a 14-person, 7-day, 3-shift roster; a 70-box 20 ft container load; a 24-hour PV + battery + 6-batch energy day; a 6-qubit noisy QAOA with ZNE.

<!-- BENCH:START -->
Measured on 2026-12-06T10:44:26.531Z with Node 24.14.1 on win32 x64 (12th Gen Intel(R) Core(TM) i7-12700H, 20 logical cores). Times are medians of up to 1 run(s); objective values are seeded and reproducible. Quick mode: reduced budgets.

**Max-Cut, N = 60** (G(n, 0.5), 905 edges, seed 1060)

| Solver | Cut | Gap to best (%) | Time (ms) |
| --- | --- | --- | --- |
| Greedy | 534 | 2.377 | 1.32 |
| Simulated Annealing | 547 | 0.000 | 19.74 |
| Tabu Search | 547 | 0.000 | 11.27 |
| bSB | 547 | 0.000 | 77.74 |
| dSB | 547 | 0.000 | 73.63 |
| dSB (no polish) | 547 | 0.000 | 68.40 |

**Max-Cut, N = 120** (G(n, 0.5), 3564 edges, seed 1120)

| Solver | Cut | Gap to best (%) | Time (ms) |
| --- | --- | --- | --- |
| Greedy | 2026 | 0.589 | 0.45 |
| Simulated Annealing | 2038 | 0.000 | 27.45 |
| Tabu Search | 2038 | 0.000 | 17.03 |
| bSB | 2038 | 0.000 | 195.47 |
| dSB | 2038 | 0.000 | 202.62 |
| dSB (no polish) | 2029 | 0.442 | 220.63 |

**QAOA vs dSB, N = 10** (3-regular Max-Cut, 15 edges, seed 510, optimal cut 13)

| Solver | Cut | Ratio to optimum | P(optimum) | Gates | Time (ms) |
| --- | --- | --- | --- | --- | --- |
| QAOA p=1 (statevector, expected cut) | 10.3868 | 0.7990 | 0.1320 | 65 | 67.03 |
| QAOA p=2 (statevector, expected cut) | 11.4792 | 0.8830 | 0.3021 | 120 | 89.58 |
| QAOA p=3 (statevector, expected cut) | 12.1143 | 0.9319 | 0.5127 | 175 | 175.61 |
| dSB (32 trajectories, best cut) | 13 | 1.0000 | 1.0000 | - | 1.70 |
| Exhaustive search (ground truth) | 13 | 1.0000 | - | - | 0.46 |

**QAOA vs dSB, N = 12** (3-regular Max-Cut, 18 edges, seed 512, optimal cut 15)

| Solver | Cut | Ratio to optimum | P(optimum) | Gates | Time (ms) |
| --- | --- | --- | --- | --- | --- |
| QAOA p=1 (statevector, expected cut) | 12.0104 | 0.8007 | 0.0281 | 78 | 246.42 |
| QAOA p=2 (statevector, expected cut) | 13.0938 | 0.8729 | 0.1263 | 144 | 375.11 |
| QAOA p=3 (statevector, expected cut) | 13.7704 | 0.9180 | 0.3004 | 210 | 598.94 |
| dSB (32 trajectories, best cut) | 15 | 1.0000 | 0.9375 | - | 3.20 |
| Exhaustive search (ground truth) | 15 | 1.0000 | - | - | 0.20 |

**Sheet cutting, metal_cabinet**: 68 parts (8 types) on 2500 x 1250 mm sheets, kerf 3 mm, cut mode free, area lower bound 8 sheets

| Method | Sheets | Waste (%) | Valid plan | Time (ms) |
| --- | --- | --- | --- | --- |
| Greedy FFD shelf (classical, single pass) | 9 | 14.13 | yes | 0.86 |
| Best guillotine free-rectangle run (BAF/BSSF/BLSF x 6 split rules) | 9 | 14.13 | yes | 31.13 |
| Best 2/3-stage guillotine strip run | 9 | 14.13 | yes | 31.13 |
| Best Maximal-Rectangles run (free cut mode) | 9 | 14.13 | yes | 31.13 |
| QUBO + Simulated Annealing | 9 | 14.13 | yes | 121.90 |
| QUBO + dSB | 9 | 14.13 | yes | 192.30 |
| QuboForge final (dSB, safeguarded) | 9 | 14.13 | yes | 192.30 |

**Sheet cutting, furniture_mdf**: 74 parts (7 types) on 2800 x 2100 mm sheets, kerf 4 mm, cut mode guillotine, area lower bound 5 sheets

| Method | Sheets | Waste (%) | Valid plan | Time (ms) |
| --- | --- | --- | --- | --- |
| Greedy FFD shelf (classical, single pass) | 6 | 28.59 | yes | 0.03 |
| Best guillotine free-rectangle run (BAF/BSSF/BLSF x 6 split rules) | 6 | 28.59 | yes | 10.17 |
| Best 2/3-stage guillotine strip run | 6 | 28.59 | yes | 10.17 |
| QUBO + Simulated Annealing | 7 | 38.80 | yes | 56.86 |
| QUBO + dSB | 6 | 28.59 | yes | 161.87 |
| QuboForge final (dSB, safeguarded) | 6 | 28.59 | yes | 161.87 |

**Sheet cutting, glass_facade**: 51 parts (6 types) on 3210 x 2250 mm sheets, kerf 0 mm, cut mode guillotine, area lower bound 7 sheets

| Method | Sheets | Waste (%) | Valid plan | Time (ms) |
| --- | --- | --- | --- | --- |
| Greedy FFD shelf (classical, single pass) | 8 | 23.85 | yes | 0.03 |
| Best guillotine free-rectangle run (BAF/BSSF/BLSF x 6 split rules) | 7 | 12.97 | yes | 4.49 |
| Best 2/3-stage guillotine strip run | 8 | 23.85 | yes | 4.49 |
| QUBO + Simulated Annealing | 7 | 12.97 | yes | 48.60 |
| QUBO + dSB | 7 | 12.97 | yes | 177.52 |
| QuboForge final (dSB, safeguarded) | 7 | 12.97 | yes | 177.52 |

**Sheet cutting, laser_steel_mix**: 36 parts (4 types) on 3000 x 1500 mm sheets, kerf 5 mm, cut mode free, area lower bound 8 sheets

| Method | Sheets | Waste (%) | Valid plan | Time (ms) |
| --- | --- | --- | --- | --- |
| Greedy FFD shelf (classical, single pass) | 10 | 28.09 | yes | 0.02 |
| Best guillotine free-rectangle run (BAF/BSSF/BLSF x 6 split rules) | 9 | 20.10 | yes | 5.61 |
| Best 2/3-stage guillotine strip run | 9 | 20.10 | yes | 5.61 |
| Best Maximal-Rectangles run (free cut mode) | 9 | 20.10 | yes | 5.61 |
| Best run after tail-sheet repack | 8 | 10.12 | yes | 5.61 |
| QUBO + Simulated Annealing | 9 | 20.10 | yes | 43.72 |
| QUBO + dSB | 8 | 10.12 | yes | 139.48 |
| QuboForge final (dSB, safeguarded) | 8 | 10.12 | yes | 139.48 |

**Fleet routing**: 24 deliveries, 4 vehicles, capacity 76, seed 2026

| Method | Distance (km) | Vehicles | Versus Nearest Neighbour (%) | Valid plan | Time (ms) |
| --- | --- | --- | --- | --- | --- |
| Greedy Nearest Neighbour (classical) | 290.98 | 4 | 0.00 | yes | 0.06 |
| Nearest Neighbour + 2-opt (reference) | 284.88 | 4 | 2.10 | yes | - |
| QUBO + Simulated Annealing + 2-opt | 314.25 | 4 | -8.00 | yes | 54.18 |
| QUBO + dSB + 2-opt | 280.38 | 4 | 3.64 | yes | 231.51 |

**Shift rostering**: 14 employees, 7 days, 3 shifts, 57 shift slots, minimum rest 11 h

| Method | Open slots | Rule violations | Load spread | Load std. | Penalty score | Valid | Time (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Greedy first-available roster (classical) | 1 | 0 | 4 | 1.464 | 10300.7 | no | 0.4 |
| Classical roster + the same repair/levelling (reference) | 1 | 0 | 2 | 0.378 | 10020.7 | no | 1.2 |
| Roster QUBO + Simulated Annealing + repair | 0 | 0 | 2 | 0.457 | 29.3 | yes | 35.8 |
| Roster QUBO + dSB + repair | 0 | 0 | 2 | 0.457 | 29.3 | yes | 122.0 |

**3D container loading**: 70 boxes into 5898 x 2352 x 2393 mm containers, lower bound 2

| Method | Containers | Fill (%) | 3D intersections | Unsupported | Valid | Time (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| Volume FFD, bottom-left-back, no rotation (classical) | 2 | 58.18 | 0 | 0 | yes | 5.9 |
| Best extreme-point heuristic in the pool (reference) | 2 | 58.18 | 0 | 0 | yes | 50.2 |
| Load QUBO + Simulated Annealing | 2 | 58.18 | 0 | 0 | yes | 68.4 |
| Load QUBO + dSB | 2 | 58.18 | 0 | 0 | yes | 50.2 |

**Energy arbitrage**: 400 kWp PV, 400 kWh / 100 kW battery, 6 shiftable batches, 24 hourly slots, tariff and export prices are scenario assumptions

| Method | Daily cost (TRY) | Saving (%) | Peak (kW) | Self-consumption (%) | Valid | Time (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| Earliest start + rule-based battery (classical) | 9534.80 | 0.00 | 442.0 | 86.47 | yes | 0.3 |
| Classical + exact-cost local search (reference) | 8462.00 | 11.25 | 460.0 | 99.33 | yes | 2.6 |
| Energy QUBO + dSB, decoded (no local search) | 8590.00 | 9.91 | 360.0 | 97.89 | yes | 85.1 |
| Energy QUBO + Simulated Annealing + local search | 8849.60 | 7.19 | 280.0 | 98.37 | yes | 23.5 |
| Energy QUBO + dSB + local search | 8322.00 | 12.72 | 360.0 | 99.33 | yes | 97.2 |

**Noisy QAOA and zero-noise extrapolation**: 6 qubits, p = 1, depolarizing 1-qubit 0.1 %, 2-qubit 1 %, exact density matrix; error reduction 56.76x

| Method | Expected cut | Absolute error |
| --- | --- | --- |
| Noisy, scale factor 1 (39 gates) | 5.8173 | 0.1220 |
| Noisy, scale factor 3 (117 gates) | 5.6040 | 0.3352 |
| Noisy, scale factor 5 (195 gates) | 5.4258 | 0.5134 |
| ZNE, Richardson (1, 3, 5) | 5.9371 | 0.0022 |
| ZNE, linear least squares | 5.9093 | 0.0300 |
| Ideal, noise-free (reference) | 5.9392 | 0.0000 |
<!-- BENCH:END -->

## Web platform (quboforge.com)

`node server.mjs` serves everything from `web/` with no dependencies:

| Route | File | Content |
| --- | --- | --- |
| `/` | `web/index.html` | Home: live dSB phase-space canvas, install box, six benchmark cards (`web/bench-data.js`), ecosystem matrix, consulting |
| `/studio/` | `web/studio/index.html` | The eight-module business/research studio below; also opens from `file://` |
| `/docs/` | `web/docs/index.html` | SDK, CLI, OpenQASM / ZNE and REST API with curl, fetch and Python samples |
| `/research/` | `web/research/index.html` | Equations (MathML), benchmark methodology, CITATION.cff / BibTeX, roadmap |
| `/kesim-optimizasyonu-qubo/` and three more | `web/<slug>/index.html` | Solution pages with `SoftwareApplication`, `SoftwareSourceCode`, `FAQPage` JSON-LD |
| `/sitemap.xml`, `/robots.txt`, 404 | `web/` | Search-engine files and the not-found page |

The existing public pages and legacy studio tools are TR / EN; the new factory modules and evidence copy are Turkish-first. Public pages support (`?lang=en` or the TR | EN switch; the choice is shared with the studio through `localStorage`) and dark / light. Shared assets live in `web/assets/` (`site.css`, `site.js`, `studio-bar.css`, icons). The Content-Security-Policy allows scripts from the same origin only, so pages contain no inline scripts. For production run `PORT=8820 HOST=127.0.0.1 node server.mjs` behind a TLS reverse proxy for `quboforge.com`.

## Web lab (studio)

`npm start` and open `/studio/`, or double-click `web/studio/index.html`:

- **Business mode**: Marble Slab Nesting; sheet/metal/furniture/glass cutting; traffic and fleet routing; factory shifts (plus loading and energy views).
- **Research mode**: QUBO/Max-Cut Studio; ZNE and the educational PQC lattice geometry view; recorded IBM Heron r2 hardware validation; academic benchmarks and the Unitary Foundation panel.

See [the factory guide](docs/INDUSTRIAL_V5_1.md) for imports, units, printed outputs, time windows and financial assumptions. Mode selection hides the other workspace's tabs and panels; shared site links are in a footer disclosure, leaving a single top bar.

The server exposes `POST /api/solve`, `/api/qaoa`, `/api/cutting-stock`, `/api/cvrp`, `/api/roster`, `/api/load-3d`, `/api/energy` and `/api/zne`, plus read-only `GET /api/hardware-validation`, and binds to `127.0.0.1` by default.

## Scope and limits

- dSB and bSB are classical, quantum-inspired heuristics. QuboForge makes no quantum-advantage claim; QAOA is the gate-model counterpart compared on the same instances.
- The statevector simulator is limited to 14 qubits, the density-matrix simulator to 8 (JavaScript) and 7 (pure Python) qubits by design. The noise model is a uniform depolarizing channel per gate plus readout error; real devices also have coherent, crosstalk and leakage errors.
- Readout error is not scaled by gate folding and is therefore not removed by ZNE.
- Every compiler has a safeguard: if the best constructive heuristic (or, for rostering and energy, the same repair / local search applied to the classical plan) beats the decoded QUBO plan, it is returned and the `source` field says so. The benchmark tables report the QUBO rows with the safeguard disabled.
- The energy tariff, export price and battery figures in the preset are scenario assumptions, not an official tariff.
- The 3D loader models base support and weight but not load-bearing limits of individual boxes, axle loads or unloading order.

## References

- H. Goto, K. Tatsumura, A. R. Dixon, Science Advances 5, eaav2372 (2019); H. Goto et al., Science Advances 7, eabe7953 (2021).
- E. Farhi, J. Goldstone, S. Gutmann, arXiv:1411.4028 (2014); L. Zhou et al., Physical Review X 10, 021067 (2020).
- T. Giurgica-Tiron, Y. Hindy, R. LaRose, A. Mari, W. J. Zeng, "Digital zero noise extrapolation for quantum error mitigation", IEEE QCE (2020); R. LaRose et al., "Mitiq: A software package for error mitigation on noisy quantum computers", Quantum 6, 774 (2022).
- J. Jylänki, "A Thousand Ways to Pack the Bin" (2010); T. G. Crainic, G. Perboli, R. Tadei, "Extreme point-based heuristics for three-dimensional bin packing", INFORMS Journal on Computing 20 (2008).
- A. Cross et al., "OpenQASM 3: A Broader and Deeper Quantum Assembly Language", ACM Transactions on Quantum Computing 3 (2022); A. Lucas, "Ising formulations of many NP problems", Frontiers in Physics 2 (2014).

## Licence

Apache-2.0. See `LICENSE` and `NOTICE`. Citation metadata: `CITATION.cff`.

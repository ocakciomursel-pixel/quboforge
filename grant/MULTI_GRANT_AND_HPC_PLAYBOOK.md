# Multi-Grant, HPC and Quantum Hardware Playbook: QuboForge 0.2.0

This playbook maps QuboForge work packages to funding and compute programmes, so that each deliverable is funded once, every application points at the same verifiable repository, and hardware time is requested with a budget derived from measured numbers.

Rules used throughout:

- **No double funding.** Each work package below has exactly one primary funder. If two applications succeed for overlapping work, the scope of the later one is reduced and the funder is told.
- **Verify before applying.** Programme names below are real programmes known at the time of writing; amounts, eligibility, deadlines and forms change. Every row has a "verify" column: read the current call text and record the date checked in the application folder. This file deliberately contains no amounts or deadlines that were not checked against a call text.
- **Numbers come from the benchmark runner.** Compute requests are computed from `benchmarks/results.json` and `benchmarks/results_python.json` with the formulas in section 4, never estimated by hand.

---

## 1. Work packages

| ID | Work package | Output that proves delivery |
| --- | --- | --- |
| WP1 | Releases, DOIs, CI round trips (Qiskit, PennyLane, Cirq, Mitiq, dimod) | PyPI / npm releases, Zenodo DOI, green CI |
| WP2 | G-set and QPLIB benchmark suite against best-known values | Generated report and raw results |
| WP3 | IBM Heron r2 QAOA experiments with and without ZNE | Report with circuits, transpilation statistics, raw counts, ideal / unmitigated / mitigated energies |
| WP4 | WebGPU simulated bifurcation kernel and HUBO support | Merged code, correctness tests, timing study |
| WP5 | Industrial pilots: cutting, rostering, loading, energy with real customer data | Pilot reports with baseline versus QuboForge measured on customer data, signed by the customer |
| WP6 | Documentation site, tutorials, Aqora baseline | Public site, notebooks, baseline repository |

## 2. Funding matrix

| Programme | Type | Primary fit | Verify before applying |
| --- | --- | --- | --- |
| Unitary Foundation microgrant | Open-source quantum microgrant | WP1, WP2, WP3 (developer time), WP6 | Current amount and form questions; open-source licence requirement; reporting format |
| NLnet Foundation, NGI Zero calls | Open-source / open-internet grants | WP4 (WebGPU kernel as reusable open infrastructure), WP6 | Which NGI Zero fund is open; eligibility of the topic; milestone-based payment rules |
| TÜBİTAK 1507 (KOBİ Ar-Ge Başlangıç) / 1501 (Sanayi Ar-Ge) | National SME / industry R&D | WP5 (industrial pilots, product hardening) | Company eligibility, co-financing share, which costs are eligible, call period |
| TÜBİTAK 1512 (BiGG) | Early-stage technology venture | WP5 if the product line is spun out | Founder eligibility, stage requirements |
| KOSGEB R&D and innovation support | SME support | WP5 (equipment, staff for pilots) | Current programme name and rules, company scale criteria |
| IBM Quantum Platform (Open plan, paid plans, IBM Quantum Credits programme) | Quantum hardware access | WP3 | Plan limits on QPU minutes, which Heron r2 systems are available to the plan, credits programme eligibility for researchers |
| EuroHPC JU access calls (benchmark / development / regular access; quantum computer access where offered) | HPC and quantum access | WP2, WP4 timing studies at scale | Participating-state eligibility for the applicant, call type that matches the request size, cut-off dates |
| TRUBA (TÜBİTAK ULAKBİM) | National HPC | WP2 with an academic partner | Eligibility (academic projects), account procedure |
| Cloud research credits (AWS, Google Cloud, Microsoft) | Cloud compute credits | WP2, CI and benchmark runs | Whether the programme is open, credit limits, academic affiliation requirements |

Order of submission: Unitary Foundation first (smallest, fastest, open-source focused), IBM hardware access in parallel (WP3 depends on it), then NLnet for WP4, then national programmes for WP5 with a signed pilot customer. EuroHPC / TRUBA requests follow once WP2 instances and kernels are frozen, so the request is computed from measured runtimes.

## 3. Shared application kit

Every application folder contains the same evidence, regenerated from the repository on the day of submission:

1. `README.md` and `CHANGELOG.md` of the tagged release.
2. `benchmarks/BENCHMARK_REPORT.md` and `benchmarks/results.json` from `npm run bench` (and `results_python.json` from `python python/benchmarks_py.py`), with the machine description that the script records.
3. `kontrol/web-check-report.json` and screenshots from `npm run check:web` (http and file, desktop and mobile, TR and EN).
4. Test logs: `npm test` and `python -m unittest discover -s python/tests -v`.
5. `CITATION.cff` and the Zenodo DOI of the release.
6. Budget sheet with one row per work package and the primary funder of each row.
7. CVs and verifiable links of the team (placeholders in the Unitary application must be filled first).

## 4. Compute and hardware budgets from measured numbers

**Classical compute (WP2, WP4).** For each instance family:

```
core_hours = instances x solvers x seeds x median_runtime_seconds / 3600
```

`median_runtime_seconds` comes from `results.json` (the runner reports medians); scale linearly with steps and trajectories, and add 30 % for failed or repeated jobs. Request the smallest call type that covers the total.

**QPU time (WP3).** Per instance:

```
circuits      = scale_factors x angle_settings            (ZNE: 3 scale factors, e.g. 1, 3, 5)
qpu_seconds   ~ circuits x (shots x shot_time + per_circuit_overhead)
```

Take `shot_time` and `per_circuit_overhead` from the account's own job metadata after a first small job (the runtime reports usage per job); do not use published figures from other users. Start with the dry run to fix circuits and shots:

```
python -m quboforge.ibm_runtime --dry-run --nodes 6 --p 1 --shots 4000
```

The dry run reports the native gate counts and depth that the hardware path will start from (the hardware transpiler adds routing on the heavy-hex coupling map, so hardware depth is larger; record both).

**Experiment protocol (WP3).**

1. Instances: 3-regular Max-Cut graphs where the exact optimum is known by exhaustive search (the benchmark runner already computes it), plus one rostering and one cutting QUBO reduced to the qubit budget.
2. For each instance: ideal statevector value, density-matrix prediction under the measured device error rates, unmitigated hardware value, ZNE hardware value (scale factors 1, 3, 5, Richardson and linear).
3. Publish circuits (logical and transpiled), job IDs, raw counts, the code commit and the calibration snapshot date.
4. Report the result whether or not mitigation helps.

## 5. Timeline

| Quarter | Applications | Deliverables |
| --- | --- | --- |
| Q1 | Unitary Foundation; IBM hardware access request | WP1 started; dry-run study for WP3 |
| Q2 | NLnet (WP4); national SME programme with a pilot customer (WP5) | WP1 done; WP2 report; first WP3 hardware runs |
| Q3 | EuroHPC or TRUBA request computed from WP2 runtimes | WP3 report; WP4 kernel |
| Q4 | Follow-up applications based on published results | WP5 pilot reports; WP6 documentation |

## 6. Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| No hardware time granted | Deliver WP3 as the dry-run and density-matrix study with the same scripts; state this in the report |
| Hardware noise too high for useful QAOA at the chosen size | Reduce size, report the crossover honestly |
| Overlapping awards | Re-scope the later award before signing; keep the work-package to funder table current |
| Pilot customer data cannot be published | Publish the method and aggregated measured savings with customer consent; keep raw data private |

---

## Türkçe özet

Bu plan, QuboForge iş paketlerini hibe, HPC ve kuantum donanım programlarıyla eşleştirir. İlkeler: aynı iş iki kez fonlanmaz; her başvurudan önce güncel çağrı metni okunur ve kontrol tarihi kaydedilir (bu dosyada çağrı metninden doğrulanmamış tutar veya son tarih yoktur); hesaplama ve QPU süresi talepleri elle tahmin edilmez, `benchmarks/results.json` ve kuru koşu çıktılarından formülle hesaplanır.

Önerilen sıra: önce Unitary Foundation mikro hibesi ve IBM Quantum donanım erişimi, ardından WebGPU çekirdeği için NLnet NGI Zero, gerçek müşteri pilotları için TÜBİTAK 1507 / 1501 ve KOSGEB destekleri, ölçeklenmiş kıyaslamalar için ölçülmüş sürelerle EuroHPC veya TRUBA başvurusu. IBM Heron r2 deneylerinde her örnek için ideal, gürültülü ve ZNE ile düzeltilmiş değerler, devreler, ham sayımlar ve iş kimlikleri yayımlanır; sonuç olumsuz olsa da raporlanır.


## Completed evidence update — 6 December 2026

WP3 now has an initial real IBM run: `ibm_kingston`, 156-qubit Heron r2, Job ID `dcacc306hquc73a7a3ag`, 20,480 shots. Recorded p=2 raw gains versus random: 16q +32.98% (148 raw exact hits), weighted 20q +33.62% (6 raw exact hits); best hybrid refinement 100.0% optimum. Eight Bell pairs: 97.72% mean / 98.88% peak fidelity; mean per-bit entropy 0.99923. [Source and limitations](IBM_HERON_R2_VALIDATION.md). Hardware ZNE and complete count-histogram publication remain planned. QPU execution seconds are absent from the JSON; wall time must not be substituted into a hardware-credit budget.

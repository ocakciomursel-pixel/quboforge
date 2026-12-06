# Unitary Foundation Microgrant Application: QuboForge

This document contains copy-paste ready answers for the Unitary Foundation microgrant form, followed by the milestone plan, the budget and a Turkish executive summary. Items in square brackets are placeholders that must be filled in by the applicant before submission. Check the current call text on the Unitary Foundation website before submitting; amounts and questions can change.

Requested amount: 4,000 USD (non-dilutive open-source microgrant).

---

## 1. Project title

QuboForge: an open-source quantum-inspired QUBO/Ising optimisation engine with an OpenQASM 3.0 QAOA bridge, zero-noise extrapolation and industrial problem compilers

## 2. One-sentence summary

QuboForge is an Apache-2.0, zero-dependency library that solves QUBO/Ising problems with discrete and ballistic simulated bifurcation and emits the same problems as OpenQASM 3.0 QAOA circuits that it simulates exactly, under depolarizing noise with Mitiq-compatible zero-noise extrapolation, or runs on IBM Heron r2 hardware, so classical and gate-model approaches can be compared on identical instances.

## 3. Describe your project. What will you build?

QuboForge sits between classical quantum-inspired heuristics and gate-model quantum algorithms. One problem description (a QUBO or an Ising model) can be solved classically, converted into a QAOA circuit, simulated exactly or with noise, mitigated with zero-noise extrapolation, and handed to Qiskit, Cirq, PennyLane or D-Wave Ocean, all with the same sign conventions and the same energy values.

**What already exists in the repository (version 0.2.0)**

- *Model layer.* Exact two-way QUBO <-> Ising conversion with numerical verification; DIMACS / G-set, the unconstrained binary subset of QPLIB, dictionary form `{(i, j): w}` and dimod binary quadratic models.
- *Simulated bifurcation.* bSB and dSB following Goto et al. (2019, 2021) with a stability cap on the coupling scale, many trajectories and 1-opt polish. The Python package adds an optional NumPy batch kernel (all trajectories as one matrix) while keeping zero mandatory dependencies.
- *Classical baselines.* Simulated annealing, tabu search, greedy and an exhaustive Gray-code solver for ground truth.
- *Quantum bridge.* OpenQASM 3.0 QAOA emitter; exact statevector QAOA up to 14 qubits with INTERP initialisation and derivative-free angle optimisation; an independent gate-level OpenQASM 3 simulator; Qiskit, PennyLane and Cirq exporters.
- *Noise and error mitigation.* An exact density-matrix simulator with gate-level depolarizing noise and readout error, unitary gate folding (scale factors 1, 3, 5) and Richardson / linear zero-noise extrapolation, plus a bridge that runs the same experiment through Mitiq (`execute_with_zne`, `RichardsonFactory`, `fold_gates_at_random`) on a Cirq circuit.
- *Hardware path.* An IBM Quantum runner for Heron r2 processors (Qiskit transpilation and SamplerV2) and a dry-run mode that rewrites circuits into the native gate set {rz, sx, x, cz}, verifies the rewrite and samples it under clearly labelled assumed noise.
- *Five application compilers.* 2D cutting stock (guillotine, 2/3-stage guillotine and Maximal-Rectangles placement with a guillotine-cuttability validator), capacitated vehicle routing, shift rostering with minimum-rest rules, 3D container loading with a zero-intersection and support checker, and PV + battery + production-batch energy arbitrage. Each compares against a classical baseline and reports how much repair the decoded QUBO solution needed.
- *Two runtimes and tooling.* ES modules for Node.js and the browser (with a classic-script bundle so the web lab opens from disk), a pure-Python package with the same structure, an interactive bilingual web lab, unit and integration tests in both languages, a seeded benchmark runner, CI configuration, citation and archive metadata.

**What the grant will fund (planned work, not yet done)**

1. Public releases on PyPI and npm with versioned documentation, and a Zenodo DOI for each release.
2. CI round-trip tests against Qiskit, PennyLane, Cirq, Mitiq and dimod on every commit.
3. A public benchmark suite on G-set and QPLIB instances reported against published best-known values.
4. Extended hardware experiments beyond the completed 6 December 2026 IBM job: QAOA with and without zero-noise extrapolation on instances where the exact answer is known, reported with the exact circuits, transpilation statistics and raw counts.
5. A WebGPU simulated bifurcation kernel for the browser.
6. Higher-order (HUBO) problem support.
7. A documentation site with tutorials, and an Aqora competition baseline.

**Completed hardware validation — 6 December 2026**

Official IBM Quantum Job ID **`dcacc306hquc73a7a3ag`** ran on **`ibm_kingston` (156-qubit Heron r2)**: five circuits × 4,096 = **20,480 shots**. The source file is [`benchmarks/ibm-heron-r2-2026-12-06/quboforge_ibm_heron_r2_results.json`](../benchmarks/ibm-heron-r2-2026-12-06/quboforge_ibm_heron_r2_results.json).

- 16q p=2: **+32.98%** raw mean improvement over random, **148** raw exact-optimum hits.
- 20q weighted p=2: **+33.62%** over random, **6** raw exact-optimum hits in **2²⁰** states.
- Best hybrid-refined sample: **100.0%** of the exact optimum. This includes classical refinement and is not the raw average QPU performance.
- Eight parallel Bell pairs: **97.72% mean**, **98.88% peak** reported fidelity; mean per-bit Shannon entropy **0.99923**.

[Evidence interpretation and remaining reproducibility work](IBM_HERON_R2_VALIDATION.md) distinguish measured logical widths from the physical processor size. No quantum advantage is claimed. Full raw-count histograms and a hardware ZNE comparison remain future deliverables; the committed file contains aggregate results and circuit statistics.

The v5.1 browser also demonstrates practical Turkish marble nesting, Excel import, fleet time windows and printable production documents. Industrial plan savings are classical planning comparisons and are separate from these hardware metrics.

**Current measured results**

<!-- BENCH:START -->
The local solver benchmark suite is separate from the completed IBM hardware validation above. `node benchmarks/run-benchmarks.mjs` fills this section from benchmarks/results.json.
<!-- BENCH:END -->

QuboForge makes no claim of quantum advantage. dSB and bSB are classical, quantum-inspired algorithms. QAOA is treated as their gate-model counterpart and compared on the same instances at sizes where exact simulation is possible. Simulated noise uses a stated depolarizing model; it is not a model of any particular device.

## 4. How does your project benefit the open-source quantum community?

- **A shared, honest baseline.** Strong classical references on the same instance, with ground truth by exhaustive search at small sizes, put reported QAOA approximation ratios in context.
- **Error mitigation that can be checked.** Because the density-matrix simulator is exact and deterministic, the effect of gate folding and Richardson extrapolation can be studied without shot noise, and then compared with the same experiment run through Mitiq and on hardware.
- **Framework-neutral interchange.** A problem defined once can be handed to Qiskit, Cirq, PennyLane, D-Wave Ocean or any OpenQASM 3.0 consumer; emitted circuits are checked by a second, independent simulator.
- **Low barrier to entry.** The core has no dependencies and runs in a browser tab, even opened from disk.
- **Realistic problem sources.** Five constraint-heavy industrial compilers produce structured QUBOs that are harder and more representative than random graphs.
- **Permissive licence.** Apache-2.0.

## 5. Who is on the team? What is your relevant experience?

- Applicant: [FULL NAME]
- Role: [ROLE, for example lead developer and maintainer]
- Organisation: o2io, [CITY], [COUNTRY]
- Contact e-mail: [E-MAIL ADDRESS]
- GitHub profile: [GITHUB PROFILE URL]
- Other links: [PERSONAL SITE OR LINKEDIN URL]
- Relevant experience: [TWO TO FOUR SENTENCES ON THE APPLICANT'S BACKGROUND. STATE ONLY FACTS THAT CAN BE VERIFIED.]
- Additional team members: [NAME, ROLE, LINK, OR "NONE"]

The existing repository is the main evidence of the team's ability to deliver the planned work.

## 6. What is the timeline?

Three months from the grant start date. Month 1: releases, DOIs and CI round trips. Month 2: G-set / QPLIB benchmark suite and IBM Heron r2 hardware experiments with zero-noise extrapolation. Month 3: WebGPU kernel, higher-order support, documentation, tutorials and the Aqora baseline.

## 7. How will the 4,000 USD be spent?

Mainly focused developer time on the open-source deliverables, plus small amounts for compute and documentation hosting. The breakdown below sums to 4,000 USD. No part of the grant is used for commercial features. Quantum hardware time is requested separately (see `grant/MULTI_GRANT_AND_HPC_PLAYBOOK.md`); if no hardware access is granted, the hardware milestone is delivered as the dry-run study with the same scripts.

## 8. How will you measure success?

- Releases on PyPI and npm installable with one command, each archived with a DOI.
- CI passing on every commit, including round trips against Qiskit, PennyLane, Cirq, Mitiq and dimod.
- A published benchmark report on G-set and QPLIB instances with gaps to best-known values, regenerated by one command.
- A hardware report: for each instance, the ideal, unmitigated and mitigated QAOA energies with circuits, transpilation statistics and raw counts.
- WebGPU kernel and HUBO support merged with correctness tests.
- A documentation site with at least four tutorials and a public Aqora baseline.
- Community signals after release, reported honestly in the final grant write-up.

## 9. Links

- Repository: [REPOSITORY_URL]
- Live web lab or demo video: [DEMO_URL]
- Two-minute pitch video: [VIDEO_URL]
- Project page: [PROJECT_PAGE_URL]

## 10. Anything else we should know?

- The same engine also underlies a commercial effort by o2io on sheet cutting, routing, rostering, loading and energy scheduling. The solver core, the quantum bridge, the noise and mitigation module, all five reference compilers and all benchmark tooling are and will remain open source under Apache-2.0. The grant funds only the open-source deliverables listed here.
- All randomness is seeded and all reported numbers are generated by the benchmark runner; the project policy in `CONTRIBUTING.md` is that no benchmark number is written by hand.
- Limitations are documented in the README: simulator sizes, the depolarizing-only noise model, readout error not being removed by folding, and the surrogate cost used by the energy compiler.

---

## Milestone plan (3 months)

### Month 1: Releases and framework round trips

| Deliverable | How it is checked |
| --- | --- |
| `quboforge` 0.3.0 on PyPI and npm with a Zenodo DOI | `pip install quboforge` and `npm install quboforge` succeed on a clean machine; DOI resolves |
| CI for Node.js and Python on Linux, macOS and Windows | Public CI status; all tests pass |
| Round trips with Qiskit, PennyLane, Cirq, Mitiq and dimod | CI jobs compare energies, probabilities and mitigated values with QuboForge within a stated tolerance |

### Month 2: Benchmarks and hardware

| Deliverable | How it is checked |
| --- | --- |
| G-set and QPLIB benchmark suite against best-known values | Generated report with the gap per instance and solver |
| IBM Heron r2 QAOA runs with and without ZNE on instances with known optimum | Report with circuits, transpilation statistics, raw counts, ideal / unmitigated / mitigated energies |
| NumPy kernel timing study | Measured comparison with the pure kernel in the benchmark report |

### Month 3: Browser kernel, higher-order support, documentation and community

| Deliverable | How it is checked |
| --- | --- |
| WebGPU simulated bifurcation kernel with fallback | Correctness test against the reference kernel; web lab switch |
| Higher-order (HUBO) support | Energy-equivalence tests against exhaustive search |
| Documentation site with at least four tutorials | Public URL linked from the README |
| Aqora baseline and final report | Public baseline; written summary of delivered work and measured results |

---

## Budget (4,000 USD)

| Item | Description | Amount (USD) |
| --- | --- | --- |
| Developer time, month 1 | Releases, DOIs, CI, Qiskit / PennyLane / Cirq / Mitiq / dimod round trips | 1,100 |
| Developer time, month 2 | G-set and QPLIB suite; IBM Heron r2 experiments and report | 1,200 |
| Developer time, month 3 | WebGPU kernel, HUBO support, Aqora baseline | 900 |
| Documentation and tutorials | Documentation site, four tutorials, API reference | 450 |
| Compute | Cloud CPU / GPU time for benchmark runs and CI minutes | 250 |
| Infrastructure | Domain and hosting for documentation and web lab for one year | 100 |
| **Total** | | **4,000** |

---

## Türkçe yönetici özeti

**Proje:** QuboForge, o2io tarafından geliştirilen, Apache-2.0 lisanslı ve zorunlu bağımlılığı olmayan açık kaynak bir QUBO/Ising optimizasyon motorudur. Aynı problemi kuantum-ilhamlı klasik çözücülerle (dSB, bSB) çözer, OpenQASM 3.0 QAOA devresine dönüştürür, devreyi tam olarak ya da depolarize gürültü altında simüle eder, sıfır-gürültü ekstrapolasyonuyla (Mitiq uyumlu) hatayı azaltır ve IBM Heron r2 donanımına hazırlar.

**Talep edilen tutar:** 4.000 USD (hisse devri gerektirmeyen açık kaynak mikro hibe).

**Bugün depoda hazır olanlar (0.2.0):** QUBO-Ising dönüşümü ve dosya biçimleri (dimod dahil); NumPy toplu çekirdek seçenekli dSB ve bSB; klasik karşılaştırma çözücüleri; OpenQASM 3.0 QAOA köprüsü ve iki bağımsız simülatör; yoğunluk matrisi gürültü modeli, kapı katlama ve Richardson ekstrapolasyonu, Mitiq köprüsü; IBM Heron r2 koşucusu ve hesap gerektirmeyen kuru koşu; beş sanayi derleyicisi (plaka kesim, filo rotası, vardiya çizelgesi, 3B konteyner yükleme, GES ve batarya enerji arbitrajı); çift tıklamayla da açılan iki dilli web laboratuvarı; her iki dilde testler, tekrarlanabilir kıyaslama aracı, CI ve atıf meta verileri.

**Hibe ile yapılacak işler (planlanan):** PyPI ve npm sürümleri ve DOI; Qiskit, PennyLane, Cirq, Mitiq ve dimod ile gidiş-dönüş testleri; G-set ve QPLIB kıyaslama paketi; IBM Heron r2 üzerinde ZNE'li ve ZNE'siz QAOA deneyleri; WebGPU çekirdeği; yüksek dereceli (HUBO) destek; dokümantasyon, eğitimler ve Aqora başlangıç çözümü.

**Bütçe:** Geliştirici emeği 3.200 USD, dokümantasyon 450 USD, hesaplama 250 USD, altyapı 100 USD. Toplam 4.000 USD. Donanım süresi ayrıca talep edilir.

**Dürüstlük ilkesi:** Proje kuantum üstünlüğü iddia etmez. Raporlardaki tüm sayılar `node benchmarks/run-benchmarks.mjs` ile ölçülerek üretilir; simüle gürültü belirtilen depolarize modeldir, belirli bir cihazın modeli değildir.

**Başvuru öncesi doldurulacak alanlar:** Başvuranın adı, rolü, şehir ve ülke, e-posta, GitHub ve diğer bağlantılar, deneyim özeti, depo, demo ve video bağlantıları.

# QuboForge v5.1 Industrial Edition — IBM hardware evidence

Evidence is read from [`quboforge_ibm_heron_r2_results.json`](../benchmarks/ibm-heron-r2-2026-12-06/quboforge_ibm_heron_r2_results.json), timestamp **2026-12-06T02:18:56.535512+00:00**. This is a recorded real-hardware run, distinct from the local dry-run simulator. The studio embeds this file at build time for offline use and can refresh it through `GET /api/hardware-validation`. Refreshing reads the file; it does not submit a new quantum job.

| Evidence | Recorded value |
| --- | --- |
| Official IBM Quantum Job ID | `dcacc306hquc73a7a3ag` |
| Backend / processor | `ibm_kingston` / 156-qubit IBM Heron r2 |
| Workload | Five circuits, 4,096 shots each: **20,480 shots** total |
| 16 logical qubits, 3-regular Max-Cut, p=2 | Raw mean cut **15.9575**, random expectation **12.0**, **+32.98%** vs random; **148** raw exact-optimum hits; exact optimum **22.0** |
| 20 logical qubits, weighted heavy-hex Max-Cut, p=2 | Raw mean cut **17.5709**, random expectation **13.15**, **+33.62%** vs random; **6** raw exact-optimum hits in **2²⁰** states; exact optimum **26.3** |
| Hybrid refinement | Best refined sample / exact optimum **100.0%** for both problems |
| Eight parallel Bell pairs | Mean reported fidelity **97.72%**, peak **98.88%** |
| Mean Shannon entropy per measured bit | **0.99923** |

The 156 figure is the physical processor size, not the logical width of the QAOA experiments. Raw p=2 mean approximation ratios are **0.7253** (16q) and **0.6681** (20q). The hybrid 100% number describes the **best** sample after classical refinement, not the average raw hardware approximation ratio or a 100% shot success rate. Gains use the stated random expectation, not an industrial routing or nesting baseline.

Bell metrics and entropy are reported as recorded; these measurements alone do not establish fault tolerance, cryptographic randomness certification or quantum advantage. QPU execution seconds are `null` in the source, so neither a QPU-time nor a monetary-cost claim is made. The source reports 26.32 seconds wall time, which is a different measurement.

This checkout contains aggregate results and circuit statistics. It does not contain the full raw per-bitstring histogram or a hardware ZNE experiment. Those remain future reproducibility deliverables for the Microgrant. No grant submission, acceptance, release publication or production deployment is implied by this local update.

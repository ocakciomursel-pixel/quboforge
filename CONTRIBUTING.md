# Contributing to quboforge

Thank you for considering a contribution. quboforge is an Apache-2.0 project maintained by o2io. This guide covers the development setup, the commands you need, and the conventions the code base follows.

## Development setup

Requirements:

- Node.js >= 18
- Python >= 3.9 (only for the Python package)

There are no runtime dependencies in either language. Clone the repository and you are ready to work; no install step is required for the JavaScript core.

```
git clone [REPOSITORY_URL]
cd quboforge
```

## Commands

| Command | What it does |
| --- | --- |
| `npm test` | Runs the unit and integration tests (`node --test test/*.test.mjs`). |
| `npm run bench` | Runs the reproducible benchmark suite and regenerates `benchmarks/results.json` and `benchmarks/BENCHMARK_REPORT.md`. |
| `npm start` | Starts the zero-dependency web lab server on port 8820. |
| `python -m unittest discover -s python/tests` | Runs the Python test suite. |

All tests must pass before a pull request is merged.

## Repository layout

```
src/                     zero-dependency ES module core (Node.js and browser)
  qubo_ising.mjs         QUBO <-> Ising conversion, energies, file formats
  sb.mjs                 ballistic and discrete simulated bifurcation
  baselines.mjs          simulated annealing, tabu search, greedy, brute force
  quantum_bridge.mjs     OpenQASM 3.0 QAOA, statevector simulator, exporters
  compilers/             cutting_stock.mjs, cvrp.mjs
python/quboforge/        pure-Python package mirroring the core
benchmarks/              benchmark runner and generated reports
test/                    node:test suites
web/, server.mjs         interactive web lab
grant/                   grant application material
```

## Coding conventions

1. **Seeded randomness everywhere.** Every stochastic routine takes an explicit `seed` and draws from `makeRng(seed)` (`src/rng.mjs`) or the Python equivalent. Never call `Math.random()` or the unseeded `random` module in library code, tests or benchmarks. A result that cannot be reproduced is treated as a bug.
2. **No fabricated benchmark numbers.** Numbers in the README, the benchmark report and the grant documents come only from `benchmarks/results.json`, which is written by the benchmark runner. Do not edit generated tables by hand; rerun `npm run bench` instead. If a change makes a solver slower or worse, the report must show it.
3. **SPDX headers.** Every source file starts with `// SPDX-License-Identifier: Apache-2.0` (or `# SPDX-License-Identifier: Apache-2.0` in Python).
4. **Zero dependencies in the core.** `src/` must run unchanged in Node.js and in a browser. Optional integrations (Qiskit, PennyLane) are exposed as exporters that produce plain data and code snippets rather than imports.
5. **One sign convention.** QUBO is `E(x) = x^T Q x + offset`, Ising is `E(s) = -1/2 s^T J s - h^T s + offset`, linked by `x = (1 + s) / 2`. Measured bit 1 corresponds to `x = 1`. New code must follow this and state it where it matters.
6. **Valid outputs by construction.** Compilers must always return a feasible plan. Decoding repairs whatever the QUBO solution violates and reports how much repair was needed.
7. **Plain text.** No emoji in code, documentation or user interface text.

## Adding a solver

1. Implement the solver in `src/` as a function `(model, options) => result`. Accept either model type through `asIsing(model)` and reuse `toCsr`, `localFields` and `energyFromFields` from `src/qubo_ising.mjs`.
2. Return at least `{ solver, spins, energy, params, elapsedMs }`, where `energy` includes the model offset and `spins` is an `Int8Array` of -1/+1.
3. Register the solver name in `SOLVERS` and in the `solve` switch in `src/index.mjs`.
4. Add tests in `test/`: the reported energy must equal `isingEnergy(model, spins)`, the run must be deterministic for a fixed seed, and on small instances the result should be compared against `bruteForce`.
5. Add the solver to the relevant section of `benchmarks/run-benchmarks.mjs` and regenerate the report.
6. Mirror the solver in `python/quboforge/` with matching tests when practical.

## Adding a compiler

A compiler turns a domain problem into a QUBO and turns a bit vector back into a valid domain solution. Follow the structure of `src/compilers/cutting_stock.mjs` and `src/compilers/cvrp.mjs`:

1. `normalise...(input)`: validate and normalise the input, and throw a clear error on infeasible data.
2. `build...Qubo(problem, options)`: construct the QUBO and document the Hamiltonian, including each penalty term, in the file header.
3. `decode...(problem, x)`: map any bit vector, feasible or not, to a valid solution, and report repair statistics.
4. `validate...(input, solution)`: an independent checker that does not share code with the decoder. Tests rely on it.
5. A classical baseline for comparison, and a `solve...` entry point that returns baseline, optimised result, QUBO statistics, validation and timing.
6. Tests covering validity on several seeded instances, and a benchmark scenario.

## Pull requests

- Keep changes focused and include tests.
- Describe what changed and why, and mention any effect on benchmark results.
- By submitting a contribution you agree that it is licensed under the Apache License, Version 2.0.

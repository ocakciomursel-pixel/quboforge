// SPDX-License-Identifier: Apache-2.0
// quboforge: quantum-inspired combinatorial optimisation engine.
// Zero-dependency ES module; runs unchanged in Node.js (>= 18) and browsers.
// web/quboforge.bundle.js is the same code packed into one classic script
// (scripts/build-bundle.mjs) so the web lab also works from file://.

import { asIsing, isingEnergy, spinsToBits } from './qubo_ising.mjs';
import { simulatedBifurcation } from './sb.mjs';
import { simulatedAnnealing, tabuSearch, greedy, bruteForce } from './baselines.mjs';
import { optimizeQaoa } from './quantum_bridge.mjs';

export * from './rng.mjs';
export * from './qubo_ising.mjs';
export * from './sb.mjs';
export * from './baselines.mjs';
export * from './quantum_bridge.mjs';
export * as noise from './noise_mitigation.mjs';
export * as cuttingStock from './compilers/cutting_stock.mjs';
export * as cvrp from './compilers/cvrp.mjs';
export * as traffic from './compilers/traffic.mjs';
export * as shiftRostering from './compilers/shift_rostering.mjs';
export * as binPacking3d from './compilers/bin_packing_3d.mjs';
export * as energyArbitrage from './compilers/energy_arbitrage.mjs';
export * as dxf from './exporters/dxf.mjs';
export * as dataImport from './exporters/csv.mjs';
export * as spreadsheet from './exporters/spreadsheet.mjs';
export * as marble from './compilers/marble.mjs';
export * as latticeSvp from './compilers/lattice_svp.mjs';

export const VERSION = '5.1.0';

export const SOLVERS = ['dsb', 'bsb', 'sa', 'tabu', 'greedy', 'bruteforce', 'qaoa'];

export const COMPILERS = ['cutting_stock', 'cvrp', 'shift_rostering', 'bin_packing_3d', 'energy_arbitrage', 'lattice_svp'];

/**
 * Uniform front door: solve a QUBO or Ising model with any solver.
 * Returns { solver, spins, x, energy, elapsedMs, ... } where `energy` is the
 * objective value in both the QUBO and the Ising picture (they are identical).
 */
export function solve(model, options = {}) {
  const ising = asIsing(model);
  const solver = (options.solver || 'dsb').toLowerCase();
  let result;
  switch (solver) {
    case 'dsb':
    case 'bsb':
      result = simulatedBifurcation(ising, { ...options, mode: solver });
      break;
    case 'sa':
      result = simulatedAnnealing(ising, options);
      break;
    case 'tabu':
      result = tabuSearch(ising, options);
      break;
    case 'greedy':
      result = greedy(ising, options);
      break;
    case 'bruteforce':
      result = bruteForce(ising);
      break;
    case 'qaoa': {
      const q = optimizeQaoa(ising, options);
      const bits = q.bestSample.bits;
      const spins = Int8Array.from(bits, (b) => (b ? 1 : -1));
      result = { ...q, spins, energy: isingEnergy(ising, spins) };
      break;
    }
    default:
      throw new Error(`unknown solver "${options.solver}" (expected one of ${SOLVERS.join(', ')})`);
  }
  return { ...result, x: spinsToBits(result.spins) };
}

// SPDX-License-Identifier: Apache-2.0
// Simulated Bifurcation: ballistic (bSB) and discrete (dSB) variants.
//
// Reference: H. Goto et al., "Combinatorial optimization by simulating adiabatic
// bifurcations in nonlinear Hamiltonian systems", Sci. Adv. 5, eaav2372 (2019);
// H. Goto et al., "High-performance combinatorial optimization based on classical
// mechanics", Sci. Adv. 7, eabe7953 (2021).
//
// We minimise E(s) = -1/2 s^T J s - h^T s. Each spin is a particle with position
// x_i and momentum y_i, integrated with the symplectic Euler scheme
//
//   y_i <- y_i + [ -(a0 - a(t)) x_i + c0 (f_i(x) + h_i) ] dt
//   x_i <- x_i + a0 y_i dt
//   |x_i| > 1  =>  x_i = sgn(x_i), y_i = 0            (perfectly inelastic wall)
//
// with f_i(x) = sum_j J_ij x_j for bSB and f_i(x) = sum_j J_ij sgn(x_j) for dSB.
// c0 (f + h) is minus the gradient of E, so with the sign convention above the
// external field enters with a plus sign (it reads "-h_i" when the Ising energy
// is written with +h^T s). The pump a(t) ramps from 0 to a0; the origin becomes
// unstable and every x_i bifurcates towards -1 or +1.

import { toCsr, localFields, energyFromFields, asIsing } from './qubo_ising.mjs';
import { makeRng, now } from './rng.mjs';

export const SCHEDULES = {
  linear: (u) => u,
  cosine: (u) => 0.5 * (1 - Math.cos(Math.PI * u)),
};

/** c0 = 0.5 a0 / (sqrt(N) sigma_J), sigma_J = RMS of the off-diagonal couplings. */
export function autoC0(csr, a0 = 1) {
  const n = csr.n;
  let sumSq = csr.sumSq;
  let count = n * (n - 1);
  let fieldSq = 0;
  for (let i = 0; i < n; i++) fieldSq += csr.h[i] * csr.h[i];
  if (fieldSq > 0) {
    // A field acts like couplings to one extra, fixed spin.
    sumSq += 2 * fieldSq;
    count = (n + 1) * n;
  }
  const sigma = Math.sqrt(sumSq / Math.max(1, count));
  if (!(sigma > 0)) return 1;
  return (0.5 * a0) / (Math.sqrt(n) * sigma);
}

/** |lambda|_max of J by power iteration (deterministic start vector). */
export function spectralRadius(csr, iterations = 40) {
  const { n, rowPtr, col, val } = csr;
  let v = new Float64Array(n);
  let w = new Float64Array(n);
  let norm = 0;
  for (let i = 0; i < n; i++) {
    v[i] = 1 + 0.37 * Math.sin(12.9898 * (i + 1));
    norm += v[i] * v[i];
  }
  norm = Math.sqrt(norm);
  for (let i = 0; i < n; i++) v[i] /= norm;
  let rho = 0;
  for (let it = 0; it < iterations; it++) {
    let sq = 0;
    for (let i = 0; i < n; i++) {
      let acc = 0;
      for (let p = rowPtr[i]; p < rowPtr[i + 1]; p++) acc += val[p] * v[col[p]];
      w[i] = acc;
      sq += acc * acc;
    }
    rho = Math.sqrt(sq);
    if (!(rho > 0)) return 0;
    for (let i = 0; i < n; i++) w[i] /= rho;
    const tmp = v;
    v = w;
    w = tmp;
  }
  return rho;
}

/**
 * Linear stability bound of the symplectic Euler step. A mode of J with
 * eigenvalue -|lambda| is a harmonic oscillator of squared frequency
 * a0 (detuning + c0 |lambda|); the integrator is stable while that times dt^2
 * stays below 4. Penalty-heavy QUBOs (low-rank, strongly negative modes) can
 * violate this with the textbook c0, so c0 is capped at
 * `margin * (4 / (a0 dt^2) - a0) / rho(J)`. For Sherrington-Kirkpatrick-like
 * matrices the textbook value is already below the cap and nothing changes.
 */
export function stableC0(c0, rho, a0, dt, margin = 0.6) {
  if (!(rho > 0)) return c0;
  const limit = (margin * (4 / (a0 * dt * dt) - a0)) / rho;
  return limit > 0 && c0 > limit ? limit : c0;
}

/**
 * Steepest-descent single-spin-flip polish (1-opt). Flipping spin i changes the
 * energy by dE_i = 2 s_i g_i; the most negative dE is applied until none is left.
 * Mutates `s` and `g` in place and returns the number of flips.
 */
export function polish1opt(csr, s, g, maxFlips = Infinity) {
  const { n, rowPtr, col, val } = csr;
  let flips = 0;
  while (flips < maxFlips) {
    let best = -1;
    let bestDelta = -1e-12;
    for (let i = 0; i < n; i++) {
      const d = 2 * s[i] * g[i];
      if (d < bestDelta) {
        bestDelta = d;
        best = i;
      }
    }
    if (best < 0) break;
    const delta = -2 * s[best];
    s[best] = -s[best];
    for (let p = rowPtr[best]; p < rowPtr[best + 1]; p++) g[col[p]] += val[p] * delta;
    flips++;
  }
  return flips;
}

/**
 * Run simulated bifurcation on an Ising (or QUBO) model.
 *
 * options:
 *   mode            'dsb' | 'bsb'
 *   steps           integration steps per trajectory (default 1000)
 *   dt              time step (default 1.0 for dSB, 0.5 for bSB)
 *   a0              final pump amplitude / detuning (default 1)
 *   c0              coupling scale (default: autoC0, capped by stableC0)
 *   stabilize       apply the stability cap to the automatic c0 (default true)
 *   schedule        'linear' | 'cosine'
 *   nTrajectories   independent trajectories (default 64)
 *   polish          1-opt steepest descent on each final sign vector (default true)
 *   seed            RNG seed
 *   historyPoints   number of recorded samples (0 disables recording)
 *   traceSpins      how many x_i of trajectory 0 to record (default min(n, 64))
 */
export function simulatedBifurcation(model, options = {}) {
  const ising = asIsing(model);
  const csr = options.csr || toCsr(ising);
  const n = csr.n;
  const mode = (options.mode || 'dsb').toLowerCase();
  if (mode !== 'dsb' && mode !== 'bsb') throw new Error(`unknown SB mode: ${options.mode}`);
  const discrete = mode === 'dsb';
  const steps = options.steps ?? 1000;
  const a0 = options.a0 ?? 1;
  const dt = options.dt ?? (discrete ? 1.0 : 0.5);
  const c0Auto = autoC0(csr, a0);
  let c0 = options.c0 ?? c0Auto;
  let rho = null;
  if (options.c0 === undefined && (options.stabilize ?? true)) {
    rho = spectralRadius(csr);
    c0 = stableC0(c0, rho, a0, dt);
  }
  const scheduleName = options.schedule || 'linear';
  const schedule = SCHEDULES[scheduleName];
  if (!schedule) throw new Error(`unknown pump schedule: ${scheduleName}`);
  const nTraj = Math.max(1, Math.floor(options.nTrajectories ?? 64));
  const doPolish = options.polish ?? true;
  const rng = makeRng(options.seed ?? 1);
  const historyPoints = Math.min(options.historyPoints ?? 0, steps);
  const traceSpins = Math.min(options.traceSpins ?? 64, n);
  const t0 = now();

  const { rowPtr, col, val, h } = csr;
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const src = new Float64Array(n); // x for bSB, sgn(x) for dSB
  const s = new Int8Array(n);
  const g = new Float64Array(n);

  let history = null;
  let recordEvery = 0;
  if (historyPoints > 0) {
    recordEvery = Math.max(1, Math.floor(steps / historyPoints));
    const m = Math.floor(steps / recordEvery);
    history = {
      t: new Float64Array(m),
      pump: new Float64Array(m),
      bestEnergy: new Float64Array(m).fill(Infinity),
      meanEnergy: new Float64Array(m),
      bifurcated: new Float64Array(m),
      x: Array.from({ length: m }, () => new Float32Array(traceSpins)),
      traceSpins,
      points: m,
    };
  }

  const trajectoryEnergies = new Float64Array(nTraj);
  const trajectoryRawEnergies = new Float64Array(nTraj);
  const trajectorySpins = [];
  let bestEnergy = Infinity;
  let bestRaw = Infinity;
  let bestSpins = null;
  let totalFlips = 0;

  for (let traj = 0; traj < nTraj; traj++) {
    for (let i = 0; i < n; i++) {
      x[i] = rng.uniform(-0.1, 0.1);
      y[i] = rng.uniform(-0.1, 0.1);
    }
    for (let step = 0; step < steps; step++) {
      const a = a0 * schedule(step / steps);
      const detune = a0 - a;
      if (discrete) {
        for (let i = 0; i < n; i++) src[i] = x[i] >= 0 ? 1 : -1;
      } else {
        for (let i = 0; i < n; i++) src[i] = x[i];
      }
      for (let i = 0; i < n; i++) {
        let f = h[i];
        for (let p = rowPtr[i]; p < rowPtr[i + 1]; p++) f += val[p] * src[col[p]];
        y[i] += (-detune * x[i] + c0 * f) * dt;
      }
      for (let i = 0; i < n; i++) {
        let xi = x[i] + a0 * y[i] * dt;
        if (xi > 1) {
          xi = 1;
          y[i] = 0;
        } else if (xi < -1) {
          xi = -1;
          y[i] = 0;
        }
        x[i] = xi;
      }
      if (history && (step + 1) % recordEvery === 0) {
        const k = (step + 1) / recordEvery - 1;
        if (k < history.points) {
          let walls = 0;
          for (let i = 0; i < n; i++) {
            s[i] = x[i] >= 0 ? 1 : -1;
            if (x[i] === 1 || x[i] === -1) walls++;
          }
          localFields(csr, s, g);
          const e = energyFromFields(csr, s, g);
          if (e < history.bestEnergy[k]) history.bestEnergy[k] = e;
          history.meanEnergy[k] += e / nTraj;
          history.bifurcated[k] += walls / n / nTraj;
          if (traj === 0) {
            history.t[k] = (step + 1) * dt;
            history.pump[k] = a;
            const row = history.x[k];
            for (let i = 0; i < traceSpins; i++) row[i] = x[i];
          }
        }
      }
    }
    for (let i = 0; i < n; i++) s[i] = x[i] >= 0 ? 1 : -1;
    localFields(csr, s, g);
    const raw = energyFromFields(csr, s, g);
    trajectoryRawEnergies[traj] = raw;
    if (raw < bestRaw) bestRaw = raw;
    let e = raw;
    if (doPolish) {
      totalFlips += polish1opt(csr, s, g);
      e = energyFromFields(csr, s, g);
    }
    trajectoryEnergies[traj] = e;
    trajectorySpins.push(Int8Array.from(s));
    if (e < bestEnergy) {
      bestEnergy = e;
      bestSpins = trajectorySpins[traj];
    }
  }

  return {
    solver: mode,
    spins: bestSpins,
    energy: bestEnergy,
    rawEnergy: bestRaw,
    trajectoryEnergies,
    trajectoryRawEnergies,
    trajectorySpins,
    polishFlips: totalFlips,
    params: {
      mode,
      steps,
      dt,
      a0,
      c0,
      c0Auto,
      c0Capped: c0 < c0Auto,
      spectralRadius: rho,
      schedule: scheduleName,
      nTrajectories: nTraj,
      polish: doPolish,
    },
    history,
    elapsedMs: now() - t0,
  };
}

export const dSB = (model, options = {}) => simulatedBifurcation(model, { ...options, mode: 'dsb' });
export const bSB = (model, options = {}) => simulatedBifurcation(model, { ...options, mode: 'bsb' });

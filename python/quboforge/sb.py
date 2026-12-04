# SPDX-License-Identifier: Apache-2.0
"""Simulated Bifurcation: ballistic (bSB) and discrete (dSB) variants.

Reference: H. Goto et al., Sci. Adv. 5, eaav2372 (2019) and Sci. Adv. 7,
eabe7953 (2021).

We minimise E(s) = -1/2 s^T J s - h^T s with the symplectic Euler scheme

    y_i <- y_i + [ -(a0 - a(t)) x_i + c0 (f_i(x) + h_i) ] dt
    x_i <- x_i + a0 y_i dt
    |x_i| > 1  =>  x_i = sgn(x_i), y_i = 0        (perfectly inelastic wall)

with f_i(x) = sum_j J_ij x_j for bSB and f_i(x) = sum_j J_ij sgn(x_j) for dSB.

Backends
    "pure"   standard library only; bit-compatible with the JavaScript core.
    "numpy"  all M trajectories advance together as an (M, N) matrix: one
             matrix product per step instead of M * nnz scalar updates. NumPy is
             optional and never imported unless this backend is selected.
    "auto"   (default) numpy when it is installed and N * M >= 256, else pure.
Both backends draw the same initial conditions from the seeded generator and
apply the same symplectic update; floating-point summation order differs, so
individual trajectories can differ in the last bits.
"""

from __future__ import annotations

import math
from typing import Any, Callable, Dict, List, Optional

from .qubo_ising import Csr, as_ising, energy_from_fields, local_fields, to_csr
from .rng import Rng, make_rng, now

BACKENDS = ("auto", "pure", "numpy")


def _import_numpy() -> Any:
    try:
        import numpy  # noqa: PLC0415 - optional dependency, imported lazily

        return numpy
    except ImportError:
        return None


def numpy_available() -> bool:
    return _import_numpy() is not None


def resolve_backend(backend: str, n: int, n_trajectories: int) -> str:
    """Map "auto" | "pure" | "numpy" to the backend that will actually run."""
    name = (backend or "auto").lower()
    if name not in BACKENDS:
        raise ValueError(f'unknown SB backend "{backend}" (expected one of {", ".join(BACKENDS)})')
    if name == "pure":
        return "pure"
    if not numpy_available():
        if name == "numpy":
            raise ImportError('backend="numpy" requires numpy: pip install "quboforge[numpy]"')
        return "pure"
    if name == "auto" and n * n_trajectories < 256:
        return "pure"
    return "numpy"

SCHEDULES: Dict[str, Callable[[float], float]] = {
    "linear": lambda u: u,
    "cosine": lambda u: 0.5 * (1.0 - math.cos(math.pi * u)),
}


def auto_c0(csr: Csr, a0: float = 1.0) -> float:
    """c0 = 0.5 a0 / (sqrt(N) sigma_J), sigma_J = RMS of the off-diagonal couplings."""
    n = csr.n
    sum_sq = csr.sum_sq
    count = n * (n - 1)
    field_sq = 0.0
    for v in csr.h:
        field_sq += v * v
    if field_sq > 0:
        # A field acts like couplings to one extra, fixed spin.
        sum_sq += 2.0 * field_sq
        count = (n + 1) * n
    sigma = math.sqrt(sum_sq / max(1, count))
    if not sigma > 0:
        return 1.0
    return (0.5 * a0) / (math.sqrt(n) * sigma)


def spectral_radius(csr: Csr, iterations: int = 40) -> float:
    """|lambda|_max of J by power iteration (deterministic start vector)."""
    n = csr.n
    adj = csr.adj
    v = [1.0 + 0.37 * math.sin(12.9898 * (i + 1)) for i in range(n)]
    norm = math.sqrt(sum(a * a for a in v))
    if not norm > 0:
        return 0.0
    v = [a / norm for a in v]
    rho = 0.0
    for _ in range(iterations):
        w = [0.0] * n
        sq = 0.0
        for i in range(n):
            acc = 0.0
            for j, val in adj[i]:
                acc += val * v[j]
            w[i] = acc
            sq += acc * acc
        rho = math.sqrt(sq)
        if not rho > 0:
            return 0.0
        v = [a / rho for a in w]
    return rho


def stable_c0(c0: float, rho: float, a0: float, dt: float, margin: float = 0.6) -> float:
    """Cap c0 by the linear stability bound of the symplectic Euler step.

    limit = margin * (4 / (a0 dt^2) - a0) / rho(J)
    """
    if not rho > 0:
        return c0
    limit = (margin * (4.0 / (a0 * dt * dt) - a0)) / rho
    return limit if (limit > 0 and c0 > limit) else c0


def polish_1opt(csr: Csr, s: List[int], g: List[float], max_flips: Optional[int] = None) -> int:
    """Steepest-descent single-spin-flip polish. Mutates s and g; returns the flip count.

    Flipping spin i changes the energy by dE_i = 2 s_i g_i.
    """
    n = csr.n
    adj = csr.adj
    flips = 0
    while max_flips is None or flips < max_flips:
        best = -1
        best_delta = -1e-12
        for i in range(n):
            d = 2.0 * s[i] * g[i]
            if d < best_delta:
                best_delta = d
                best = i
        if best < 0:
            break
        delta = -2 * s[best]
        s[best] = -s[best]
        for j, v in adj[best]:
            g[j] += v * delta
        flips += 1
    return flips


def simulated_bifurcation(
    model: Any,
    mode: str = "dsb",
    steps: int = 1000,
    dt: Optional[float] = None,
    a0: float = 1.0,
    c0: Optional[float] = None,
    schedule: str = "linear",
    n_trajectories: int = 64,
    polish: bool = True,
    seed: int = 1,
    history_points: int = 0,
    trace_spins: int = 64,
    stabilize: bool = True,
    csr: Optional[Csr] = None,
    backend: str = "auto",
) -> Dict[str, Any]:
    """Run simulated bifurcation on an Ising (or QUBO) model.

    Returns a dict with the best spins, energy, per-trajectory results, the
    effective parameters (including the backend that ran) and optionally a
    recorded history. backend: "auto" | "pure" | "numpy" (see module docstring).
    """
    if csr is None:
        csr = to_csr(as_ising(model))
    n = csr.n
    mode = (mode or "dsb").lower()
    if mode not in ("dsb", "bsb"):
        raise ValueError(f"unknown SB mode: {mode}")
    discrete = mode == "dsb"
    if dt is None:
        dt = 1.0 if discrete else 0.5
    c0_auto = auto_c0(csr, a0)
    rho: Optional[float] = None
    c0_value = c0_auto if c0 is None else c0
    if c0 is None and stabilize:
        rho = spectral_radius(csr)
        c0_value = stable_c0(c0_value, rho, a0, dt)
    if schedule not in SCHEDULES:
        raise ValueError(f"unknown pump schedule: {schedule}")
    sched = SCHEDULES[schedule]
    rng = make_rng(seed)
    history_points = min(history_points, steps)
    trace_spins = min(trace_spins, n)
    used_backend = resolve_backend(backend, n, n_trajectories)
    t0 = now()
    params = {
        "mode": mode,
        "steps": steps,
        "dt": dt,
        "a0": a0,
        "c0": c0_value,
        "c0_auto": c0_auto,
        "c0_capped": c0_value < c0_auto,
        "spectral_radius": rho,
        "schedule": schedule,
        "n_trajectories": n_trajectories,
        "polish": polish,
        "backend": used_backend,
    }
    if used_backend == "numpy":
        out = _run_numpy(csr, discrete, steps, dt, a0, c0_value, sched, n_trajectories, polish, rng, history_points, trace_spins)
        out["solver"] = mode
        out["params"] = params
        out["elapsed_ms"] = now() - t0
        return out

    adj = csr.adj
    h = csr.h
    x = [0.0] * n
    y = [0.0] * n
    src = [0.0] * n
    s = [1] * n
    g = [0.0] * n
    idx = range(n)

    history: Optional[Dict[str, Any]] = None
    record_every = 0
    if history_points > 0:
        record_every = max(1, steps // history_points)
        m = steps // record_every
        history = {
            "t": [0.0] * m,
            "pump": [0.0] * m,
            "best_energy": [math.inf] * m,
            "mean_energy": [0.0] * m,
            "bifurcated": [0.0] * m,
            "x": [[0.0] * trace_spins for _ in range(m)],
            "trace_spins": trace_spins,
            "points": m,
        }

    trajectory_energies: List[float] = []
    trajectory_raw_energies: List[float] = []
    trajectory_spins: List[List[int]] = []
    best_energy = math.inf
    best_raw = math.inf
    best_spins: Optional[List[int]] = None
    total_flips = 0
    c0dt = c0_value * dt
    a0dt = a0 * dt

    for traj in range(n_trajectories):
        for i in idx:
            x[i] = rng.uniform(-0.1, 0.1)
            y[i] = rng.uniform(-0.1, 0.1)
        for step in range(steps):
            a = a0 * sched(step / steps)
            detune_dt = (a0 - a) * dt
            if discrete:
                for i in idx:
                    src[i] = 1.0 if x[i] >= 0 else -1.0
            else:
                for i in idx:
                    src[i] = x[i]
            for i in idx:
                f = h[i]
                for j, v in adj[i]:
                    f += v * src[j]
                y[i] += -detune_dt * x[i] + c0dt * f
            for i in idx:
                xi = x[i] + a0dt * y[i]
                if xi > 1.0:
                    xi = 1.0
                    y[i] = 0.0
                elif xi < -1.0:
                    xi = -1.0
                    y[i] = 0.0
                x[i] = xi
            if history is not None and (step + 1) % record_every == 0:
                k = (step + 1) // record_every - 1
                if k < history["points"]:
                    walls = 0
                    for i in idx:
                        s[i] = 1 if x[i] >= 0 else -1
                        if x[i] == 1.0 or x[i] == -1.0:
                            walls += 1
                    local_fields(csr, s, g)
                    e = energy_from_fields(csr, s, g)
                    if e < history["best_energy"][k]:
                        history["best_energy"][k] = e
                    history["mean_energy"][k] += e / n_trajectories
                    history["bifurcated"][k] += walls / n / n_trajectories
                    if traj == 0:
                        history["t"][k] = (step + 1) * dt
                        history["pump"][k] = a
                        row = history["x"][k]
                        for i in range(trace_spins):
                            row[i] = x[i]
        for i in idx:
            s[i] = 1 if x[i] >= 0 else -1
        local_fields(csr, s, g)
        raw = energy_from_fields(csr, s, g)
        trajectory_raw_energies.append(raw)
        if raw < best_raw:
            best_raw = raw
        e = raw
        if polish:
            total_flips += polish_1opt(csr, s, g)
            e = energy_from_fields(csr, s, g)
        trajectory_energies.append(e)
        trajectory_spins.append(list(s))
        if e < best_energy:
            best_energy = e
            best_spins = trajectory_spins[traj]

    return {
        "solver": mode,
        "spins": best_spins,
        "energy": best_energy,
        "raw_energy": best_raw,
        "trajectory_energies": trajectory_energies,
        "trajectory_raw_energies": trajectory_raw_energies,
        "trajectory_spins": trajectory_spins,
        "polish_flips": total_flips,
        "params": params,
        "history": history,
        "elapsed_ms": now() - t0,
    }


def _run_numpy(
    csr: Csr,
    discrete: bool,
    steps: int,
    dt: float,
    a0: float,
    c0: float,
    sched: Callable[[float], float],
    n_traj: int,
    polish: bool,
    rng: Rng,
    history_points: int,
    trace_spins: int,
) -> Dict[str, Any]:
    """All trajectories as rows of an (M, N) matrix; one matrix product per step."""
    np = _import_numpy()
    n = csr.n
    J = np.zeros((n, n))
    for i in range(n):
        for j, v in csr.adj[i]:
            J[i, j] = v
    JT = J.T.copy()
    h = np.asarray(csr.h, dtype=float)
    X = np.empty((n_traj, n))
    Y = np.empty((n_traj, n))
    for t in range(n_traj):  # same draw order as the pure backend: x_i, y_i per spin
        for i in range(n):
            X[t, i] = rng.uniform(-0.1, 0.1)
            Y[t, i] = rng.uniform(-0.1, 0.1)
    c0dt = c0 * dt
    a0dt = a0 * dt
    history: Optional[Dict[str, Any]] = None
    record_every = 0
    if history_points > 0:
        record_every = max(1, steps // history_points)
        m = steps // record_every
        history = {
            "t": [0.0] * m, "pump": [0.0] * m, "best_energy": [math.inf] * m, "mean_energy": [0.0] * m,
            "bifurcated": [0.0] * m, "x": [[0.0] * trace_spins for _ in range(m)], "trace_spins": trace_spins, "points": m,
        }
    for step in range(steps):
        a = a0 * sched(step / steps)
        src = np.where(X >= 0, 1.0, -1.0) if discrete else X
        F = src @ JT + h
        Y += -(a0 - a) * dt * X + c0dt * F
        X += a0dt * Y
        over = np.abs(X) > 1.0
        if over.any():
            X = np.where(over, np.sign(X), X)
            Y[over] = 0.0
        if history is not None and (step + 1) % record_every == 0:
            k = (step + 1) // record_every - 1
            if k < history["points"]:
                S = np.where(X >= 0, 1.0, -1.0)
                E = -0.5 * np.einsum("ti,ti->t", S, S @ JT) - S @ h + csr.offset
                history["best_energy"][k] = float(E.min())
                history["mean_energy"][k] = float(E.mean())
                history["bifurcated"][k] = float((np.abs(X) == 1.0).mean())
                history["t"][k] = (step + 1) * dt
                history["pump"][k] = a
                history["x"][k] = [float(v) for v in X[0, :trace_spins]]
    trajectory_energies: List[float] = []
    trajectory_raw_energies: List[float] = []
    trajectory_spins: List[List[int]] = []
    best_energy = math.inf
    best_raw = math.inf
    best_spins: Optional[List[int]] = None
    total_flips = 0
    signs = np.where(X >= 0, 1, -1)
    for t in range(n_traj):
        s = [int(v) for v in signs[t]]
        g = local_fields(csr, s)
        raw = energy_from_fields(csr, s, g)
        trajectory_raw_energies.append(raw)
        best_raw = min(best_raw, raw)
        e = raw
        if polish:
            total_flips += polish_1opt(csr, s, g)
            e = energy_from_fields(csr, s, g)
        trajectory_energies.append(e)
        trajectory_spins.append(s)
        if e < best_energy:
            best_energy = e
            best_spins = s
    return {
        "spins": best_spins,
        "energy": best_energy,
        "raw_energy": best_raw,
        "trajectory_energies": trajectory_energies,
        "trajectory_raw_energies": trajectory_raw_energies,
        "trajectory_spins": trajectory_spins,
        "polish_flips": total_flips,
        "history": history,
    }


def dsb(model: Any, **options: Any) -> Dict[str, Any]:
    """Discrete simulated bifurcation."""
    options["mode"] = "dsb"
    return simulated_bifurcation(model, **options)


def bsb(model: Any, **options: Any) -> Dict[str, Any]:
    """Ballistic simulated bifurcation."""
    options["mode"] = "bsb"
    return simulated_bifurcation(model, **options)


__all__ = (
    "SCHEDULES", "BACKENDS", "auto_c0", "spectral_radius", "stable_c0", "polish_1opt",
    "simulated_bifurcation", "dsb", "bsb", "numpy_available", "resolve_backend",
)

# SPDX-License-Identifier: Apache-2.0
"""Classical reference solvers on the Ising form: SA, tabu search, greedy, brute force."""

from __future__ import annotations

import math
from typing import Any, Dict, List, Optional

from .qubo_ising import Csr, as_ising, energy_from_fields, local_fields, to_csr
from .rng import make_rng, now


def _typical_field(csr: Csr) -> float:
    """Mean over spins of sqrt(sum_j J_ij^2 + h_i^2)."""
    acc = 0.0
    for i in range(csr.n):
        sq = csr.h[i] * csr.h[i]
        for _, v in csr.adj[i]:
            sq += v * v
        acc += math.sqrt(sq)
    return acc / max(1, csr.n) or 1.0


def simulated_annealing(
    model: Any,
    sweeps: int = 400,
    restarts: int = 8,
    seed: int = 1,
    t_hot: Optional[float] = None,
    t_cold: Optional[float] = None,
    csr: Optional[Csr] = None,
) -> Dict[str, Any]:
    """Metropolis-Hastings simulated annealing with geometric cooling."""
    if csr is None:
        csr = to_csr(as_ising(model))
    n = csr.n
    adj = csr.adj
    rng = make_rng(seed)
    scale = _typical_field(csr)
    if t_hot is None:
        t_hot = 2.0 * scale
    if t_cold is None:
        t_cold = 0.02 * scale
    ratio = (t_cold / t_hot) ** (1.0 / (sweeps - 1)) if sweeps > 1 else 1.0
    t0 = now()
    s = [1] * n
    g = [0.0] * n
    best_energy = math.inf
    best_spins: List[int] = list(s)
    restart_energies: List[float] = []
    for _ in range(restarts):
        for i in range(n):
            s[i] = -1 if rng.next() < 0.5 else 1
        local_fields(csr, s, g)
        e = energy_from_fields(csr, s, g)
        run_best = e
        run_best_spins = list(s)
        temp = t_hot
        for _sweep in range(sweeps):
            for _k in range(n):
                i = rng.int(n)
                d_e = 2.0 * s[i] * g[i]
                if d_e <= 0 or rng.next() < math.exp(-d_e / temp):
                    delta = -2 * s[i]
                    s[i] = -s[i]
                    for j, v in adj[i]:
                        g[j] += v * delta
                    e += d_e
                    if e < run_best - 1e-12:
                        run_best = e
                        run_best_spins = list(s)
            temp *= ratio
        restart_energies.append(run_best)
        if run_best < best_energy:
            best_energy = run_best
            best_spins = run_best_spins
    local_fields(csr, best_spins, g)
    return {
        "solver": "sa",
        "spins": best_spins,
        "energy": energy_from_fields(csr, best_spins, g),
        "restart_energies": restart_energies,
        "params": {"sweeps": sweeps, "restarts": restarts, "t_hot": t_hot, "t_cold": t_cold},
        "elapsed_ms": now() - t0,
    }


def tabu_search(
    model: Any,
    iterations: Optional[int] = None,
    restarts: int = 4,
    tenure: Optional[int] = None,
    seed: int = 1,
    csr: Optional[Csr] = None,
) -> Dict[str, Any]:
    """Single-flip tabu search with randomised tenure and aspiration."""
    if csr is None:
        csr = to_csr(as_ising(model))
    n = csr.n
    adj = csr.adj
    if iterations is None:
        iterations = 40 * n
    if tenure is None:
        tenure = max(4, int(math.floor(n / 8 + 0.5)))
    rng = make_rng(seed)
    t0 = now()
    s = [1] * n
    g = [0.0] * n
    best_energy = math.inf
    best_spins: List[int] = list(s)
    for _ in range(restarts):
        for i in range(n):
            s[i] = -1 if rng.next() < 0.5 else 1
        tabu_until = [0] * n
        local_fields(csr, s, g)
        e = energy_from_fields(csr, s, g)
        run_best = e
        run_best_spins = list(s)
        for it in range(1, iterations + 1):
            pick = -1
            pick_delta = math.inf
            for i in range(n):
                d_e = 2.0 * s[i] * g[i]
                if tabu_until[i] > it and not (e + d_e < run_best - 1e-12):
                    continue
                if d_e < pick_delta:
                    pick_delta = d_e
                    pick = i
            if pick < 0:
                # Every move is tabu: release the oldest one.
                pick = 0
                for i in range(1, n):
                    if tabu_until[i] < tabu_until[pick]:
                        pick = i
                pick_delta = 2.0 * s[pick] * g[pick]
            delta = -2 * s[pick]
            s[pick] = -s[pick]
            for j, v in adj[pick]:
                g[j] += v * delta
            e += pick_delta
            tabu_until[pick] = it + tenure + rng.int(max(1, tenure >> 1))
            if e < run_best - 1e-12:
                run_best = e
                run_best_spins = list(s)
        if run_best < best_energy:
            best_energy = run_best
            best_spins = run_best_spins
    local_fields(csr, best_spins, g)
    return {
        "solver": "tabu",
        "spins": best_spins,
        "energy": energy_from_fields(csr, best_spins, g),
        "params": {"iterations": iterations, "restarts": restarts, "tenure": tenure},
        "elapsed_ms": now() - t0,
    }


def greedy(model: Any, csr: Optional[Csr] = None) -> Dict[str, Any]:
    """Constructive greedy: fix the undecided spin with the strongest local field."""
    if csr is None:
        csr = to_csr(as_ising(model))
    n = csr.n
    adj = csr.adj
    t0 = now()
    s = [0] * n
    g = list(csr.h)
    done = [False] * n
    for _ in range(n):
        pick = -1
        strength = -1.0
        for i in range(n):
            if done[i]:
                continue
            a = abs(g[i])
            if a > strength:
                strength = a
                pick = i
        value = 1 if g[pick] >= 0 else -1
        s[pick] = value
        done[pick] = True
        for j, v in adj[pick]:
            g[j] += v * value
    local_fields(csr, s, g)
    return {"solver": "greedy", "spins": s, "energy": energy_from_fields(csr, s, g), "params": {}, "elapsed_ms": now() - t0}


def brute_force(model: Any) -> Dict[str, Any]:
    """Exhaustive Gray-code search (n <= 24), used as ground truth."""
    csr = to_csr(as_ising(model))
    n = csr.n
    adj = csr.adj
    if n > 24:
        raise ValueError("brute_force: n must be <= 24")
    t0 = now()
    s = [-1] * n
    g = [0.0] * n
    local_fields(csr, s, g)
    e = energy_from_fields(csr, s, g)
    best_energy = e
    worst_energy = e
    best_code = 0
    code = 0
    for k in range(1, 1 << n):
        i = (k & -k).bit_length() - 1
        d_e = 2.0 * s[i] * g[i]
        delta = -2 * s[i]
        s[i] = -s[i]
        for j, v in adj[i]:
            g[j] += v * delta
        e += d_e
        code ^= 1 << i
        if e < best_energy - 1e-12:
            best_energy = e
            best_code = code
        if e > worst_energy:
            worst_energy = e
    spins = [1 if (best_code >> i) & 1 else -1 for i in range(n)]
    local_fields(csr, spins, g)
    return {
        "solver": "bruteforce",
        "spins": spins,
        "energy": energy_from_fields(csr, spins, g),
        "worst_energy": worst_energy,
        "elapsed_ms": now() - t0,
    }


__all__ = ("simulated_annealing", "tabu_search", "greedy", "brute_force")

# SPDX-License-Identifier: Apache-2.0
"""Reproducible benchmark for the pure-Python quboforge package.

    python python/benchmarks_py.py

Runs Max-Cut N=60 (greedy / SA / dSB / bSB), QAOA-vs-dSB at N=10, the pure
versus NumPy simulated-bifurcation kernels at N=80 with 32 trajectories (the
NumPy row appears only when numpy is installed) and a small ZNE experiment,
with fixed seeds, and writes benchmarks/results_python.json. Every number in
that file is measured by this run (time.perf_counter); nothing is hard-coded.
"""

from __future__ import annotations

import json
import os
import platform
import sys
import time
from typing import Any, Dict, List

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import quboforge as qf  # noqa: E402


def _timed(fn: Any) -> Dict[str, Any]:
    t0 = time.perf_counter()
    result = fn()
    result["wall_ms"] = (time.perf_counter() - t0) * 1000.0
    return result


def bench_max_cut(n: int = 60, density: float = 0.5, graph_seed: int = 1060) -> Dict[str, Any]:
    graph = qf.random_graph(n, density, seed=graph_seed)
    ising = qf.max_cut_to_ising(graph)
    runs = [
        ("greedy", lambda: qf.greedy(ising)),
        ("sa", lambda: qf.simulated_annealing(ising, sweeps=200, restarts=4, seed=1)),
        ("dsb", lambda: qf.dsb(ising, steps=300, n_trajectories=16, seed=1)),
        ("bsb", lambda: qf.bsb(ising, steps=300, n_trajectories=16, seed=1)),
    ]
    rows: List[Dict[str, Any]] = []
    for name, fn in runs:
        result = _timed(fn)
        cut = qf.cut_value(graph, result["spins"])
        rows.append({"solver": name, "cut": cut, "energy": result["energy"], "ms": result["wall_ms"],
                     "params": result.get("params", {})})
        print(f"max-cut N={n} {name:<7} cut={cut:g} ms={result['wall_ms']:.1f}")
    best = max(r["cut"] for r in rows)
    for r in rows:
        r["gap_to_best_pct"] = 100.0 * (best - r["cut"]) / best if best else 0.0
    return {"n": n, "density": density, "graph_seed": graph_seed, "edges": len(graph.edges),
            "best_cut": best, "rows": rows}


def bench_qaoa_vs_dsb(n: int = 10, graph_seed: int = 510) -> Dict[str, Any]:
    graph = qf.random_regular_graph(n, 3, seed=graph_seed)
    ising = qf.max_cut_to_ising(graph)
    exact = _timed(lambda: qf.brute_force(ising))
    optimum_cut = -exact["energy"]
    rows: List[Dict[str, Any]] = []
    for p in (1, 2):
        q = _timed(lambda p=p: qf.optimize_qaoa(ising, p=p, seed=1, max_evals=600, grid_gamma=20, grid_beta=12))
        rows.append({
            "solver": f"qaoa-p{p}",
            "expected_cut": -q["expectation"],
            "cut_ratio": (-q["expectation"]) / optimum_cut if optimum_cut else 1.0,
            "p_optimal": q["p_optimal"],
            "best_sampled_cut": -q["best_sample"]["energy"],
            "evals": q["evals"],
            "ms": q["wall_ms"],
        })
        print(f"qaoa N={n} p={p} <cut>={-q['expectation']:.4f} P(opt)={q['p_optimal']:.4f} ms={q['wall_ms']:.1f}")
    d = _timed(lambda: qf.dsb(ising, steps=300, n_trajectories=32, seed=1))
    dsb_cut = qf.cut_value(graph, d["spins"])
    rows.append({"solver": "dsb", "cut": dsb_cut, "cut_ratio": dsb_cut / optimum_cut if optimum_cut else 1.0,
                 "found_optimum": abs(dsb_cut - optimum_cut) < 1e-9, "ms": d["wall_ms"]})
    print(f"dsb  N={n} cut={dsb_cut:g} optimum={optimum_cut:g} ms={d['wall_ms']:.1f}")
    return {"n": n, "graph": "3-regular", "graph_seed": graph_seed, "optimum_cut": optimum_cut,
            "brute_force_ms": exact["wall_ms"], "rows": rows}


def bench_sb_backends(n: int = 80, trajectories: int = 32, steps: int = 200, graph_seed: int = 1080) -> Dict[str, Any]:
    """Pure-Python versus NumPy batch kernel on the same seeded instance (speed-up is measured, not assumed)."""
    graph = qf.random_graph(n, 0.5, seed=graph_seed)
    ising = qf.max_cut_to_ising(graph)
    rows: List[Dict[str, Any]] = []
    backends = ["pure"] + (["numpy"] if qf.sb.numpy_available() else [])
    for backend in backends:
        result = _timed(lambda b=backend: qf.dsb(ising, steps=steps, n_trajectories=trajectories, seed=1, backend=b))
        rows.append({"backend": backend, "cut": qf.cut_value(graph, result["spins"]), "ms": result["wall_ms"]})
        print(f"dSB backend={backend:<5} N={n} M={trajectories} cut={rows[-1]['cut']:g} ms={result['wall_ms']:.1f}")
    speedup = rows[0]["ms"] / rows[1]["ms"] if len(rows) == 2 and rows[1]["ms"] > 0 else None
    return {"n": n, "trajectories": trajectories, "steps": steps, "numpy_available": len(rows) == 2,
            "speedup_numpy_vs_pure": speedup, "rows": rows}


def bench_zne(n: int = 4, p2: float = 0.02) -> Dict[str, Any]:
    ising = qf.max_cut_to_ising(qf.random_regular_graph(n, 3, seed=1))
    result = _timed(lambda: qf.zne_qaoa(ising, p=1, seed=1, p1=0.001, p2=p2, max_evals=600))
    print(f"zne N={n} unmitigated error={result['errors']['unmitigated']:.5f} richardson error={result['errors']['richardson']:.5f}")
    return {"n": n, "p2": p2, "ideal": result["ideal"], "noisy": result["noisy"], "zne": result["zne"],
            "errors": result["errors"], "ms": result["wall_ms"]}


def main() -> int:
    started = time.strftime("%Y-%m-%dT%H:%M:%S%z")
    results = {
        "package": "quboforge (python)",
        "version": qf.__version__,
        "generated_at": started,
        "python": platform.python_version(),
        "platform": platform.platform(),
        "optional_packages": qf.ecosystem.optional_packages(),
        "max_cut": bench_max_cut(),
        "qaoa_vs_dsb": bench_qaoa_vs_dsb(),
        "sb_backends": bench_sb_backends(),
        "zne": bench_zne(),
    }
    out_dir = os.path.join(os.path.dirname(HERE), "benchmarks")
    os.makedirs(out_dir, exist_ok=True)
    out_path = os.path.join(out_dir, "results_python.json")
    with open(out_path, "w", encoding="utf-8") as fh:
        json.dump(results, fh, indent=2)
        fh.write("\n")
    print(f"wrote {out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

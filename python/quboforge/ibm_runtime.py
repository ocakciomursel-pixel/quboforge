# SPDX-License-Identifier: Apache-2.0
"""Run a QuboForge QAOA circuit on an IBM Quantum Heron r2 processor, or rehearse it.

Two modes
    dry run   (no account, standard library only) The circuit is rewritten into the
              Heron native gate set {rz, sx, x, cz}, the rewrite is verified
              against the logical circuit, and it is executed on the built-in
              density-matrix simulator with depolarizing and readout noise at
              assumed, typical Heron-class error rates (they are not calibration
              data of any device). Shots are sampled with a seeded generator.
    hardware  Needs qiskit and qiskit-ibm-runtime (pip install "quboforge[ibm]")
              and an API key in the IBM_QUANTUM_TOKEN environment variable. The
              circuit is transpiled by Qiskit for the chosen backend (layout and
              routing on the heavy-hex coupling map) and sampled with SamplerV2.
              The token is never printed or stored.

Command line
    python -m quboforge.ibm_runtime --dry-run --nodes 6 --p 1 --shots 4000
    IBM_QUANTUM_TOKEN=... python -m quboforge.ibm_runtime --backend ibm_fez --nodes 10

Counts use the Qiskit convention: the bitstring key is c[n-1] ... c[0], so the
rightmost character is qubit 0.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
from typing import Any, Dict, List, Mapping, Optional, Sequence

from .mitiq_bridge import DensityMatrix, apply_readout_error
from .quantum_bridge import energy_table, optimize_qaoa, parse_qasm3, qaoa_qasm3, simulate_qasm3
from .qubo_ising import as_ising, max_cut_to_ising, random_regular_graph
from .rng import make_rng, now

# Heron r2 processors listed on the IBM Quantum Platform when this module was
# written. Availability changes; check the platform before submitting jobs.
HERON_R2_BACKENDS = ("ibm_fez", "ibm_marrakesh", "ibm_kingston")
HERON_NATIVE_GATES = ("rz", "sx", "x", "cz")
# Assumed typical error rates for the dry run only (not device calibration data).
HERON_ASSUMED_ERRORS = {"p1": 2.5e-4, "p2": 3.0e-3, "readout": 1.2e-2}
TOKEN_ENV = "IBM_QUANTUM_TOKEN"

_HALF_PI = math.pi / 2.0


def _h(q: int) -> List[Dict[str, Any]]:
    return [{"gate": "rz", "params": [_HALF_PI], "qubits": [q]}, {"gate": "sx", "params": [], "qubits": [q]},
            {"gate": "rz", "params": [_HALF_PI], "qubits": [q]}]


def to_heron_native(ops: Sequence[Mapping[str, Any]]) -> List[Dict[str, Any]]:
    """Rewrite {h, x, y, z, s, sdg, rx, ry, rz, p, cx, cz} into {rz, sx, x, cz} (equal up to global phase)."""
    out: List[Dict[str, Any]] = []
    for op in ops:
        gate, params, qs = op["gate"], list(op.get("params") or []), list(op["qubits"])
        q = qs[0]
        if gate in ("rz", "x", "sx", "cz"):
            out.append({"gate": gate, "params": params, "qubits": qs})
        elif gate == "h":
            out.extend(_h(q))
        elif gate == "rx":
            # rx(t) = h rz(t) h, with h = rz(pi/2) sx rz(pi/2) up to phase
            out.extend([{"gate": "rz", "params": [_HALF_PI], "qubits": [q]}, {"gate": "sx", "params": [], "qubits": [q]},
                        {"gate": "rz", "params": [params[0] + math.pi], "qubits": [q]}, {"gate": "sx", "params": [], "qubits": [q]},
                        {"gate": "rz", "params": [_HALF_PI], "qubits": [q]}])
        elif gate == "ry":
            # ry(t) = s rx(t) sdg
            out.append({"gate": "rz", "params": [-_HALF_PI], "qubits": [q]})
            out.extend(to_heron_native([{"gate": "rx", "params": params, "qubits": [q]}]))
            out.append({"gate": "rz", "params": [_HALF_PI], "qubits": [q]})
        elif gate in ("z", "s", "sdg", "p"):
            angle = {"z": math.pi, "s": _HALF_PI, "sdg": -_HALF_PI}.get(gate, params[0] if params else 0.0)
            out.append({"gate": "rz", "params": [angle], "qubits": [q]})
        elif gate == "y":
            out.append({"gate": "rz", "params": [math.pi], "qubits": [q]})
            out.append({"gate": "x", "params": [], "qubits": [q]})
        elif gate == "cx":
            control, target = qs
            out.extend(_h(target))
            out.append({"gate": "cz", "params": [], "qubits": [control, target]})
            out.extend(_h(target))
        else:
            raise ValueError(f'to_heron_native: unsupported gate "{gate}"')
    return out


def native_qasm(ops: Sequence[Mapping[str, Any]], n: int, measure: bool = True) -> str:
    """OpenQASM 3.0 text of a native-gate operation list."""
    lines = ["OPENQASM 3.0;", 'include "stdgates.inc";', "", f"// Heron native gates {', '.join(HERON_NATIVE_GATES)}",
             f"qubit[{n}] q;", f"bit[{n}] c;", ""]
    for op in ops:
        args = ", ".join(f"q[{x}]" for x in op["qubits"])
        if op["params"]:
            lines.append(f"{op['gate']}({float(op['params'][0])!r}) {args};")
        else:
            lines.append(f"{op['gate']} {args};")
    if measure:
        lines.append("measure q -> c;")
    return "\n".join(lines) + "\n"


def circuit_stats(ops: Sequence[Mapping[str, Any]], n: int) -> Dict[str, Any]:
    depth_at = [0] * max(1, n)
    counts: Dict[str, int] = {}
    for op in ops:
        counts[op["gate"]] = counts.get(op["gate"], 0) + 1
        d = max(depth_at[q] for q in op["qubits"])
        for q in op["qubits"]:
            depth_at[q] = d + 1
    return {"gates": len(ops), "two_qubit_gates": sum(1 for o in ops if len(o["qubits"]) == 2), "depth": max(depth_at), "counts": counts}


def estimated_success(stats: Mapping[str, Any], n: int, errors: Mapping[str, float] = HERON_ASSUMED_ERRORS) -> float:
    """Product-of-fidelities estimate (rz is virtual on IBM hardware and error-free)."""
    one_q = sum(v for g, v in stats["counts"].items() if g in ("sx", "x"))
    return ((1 - errors["p1"]) ** one_q) * ((1 - errors["p2"]) ** stats["two_qubit_gates"]) * ((1 - errors["readout"]) ** n)


def bits_from_key(key: str) -> List[int]:
    """Qiskit bitstring 'c[n-1]...c[0]' -> [b_0, b_1, ...]."""
    return [int(ch) for ch in reversed(key.replace(" ", ""))]


def key_from_code(code: int, n: int) -> str:
    return "".join(str((code >> i) & 1) for i in reversed(range(n)))


def _summarise(counts: Mapping[str, int], table: Sequence[float], ground: float) -> Dict[str, Any]:
    shots = sum(counts.values())
    best_key = min(counts, key=lambda k: table[int(k, 2)])
    mean = sum(v * table[int(k, 2)] for k, v in counts.items()) / max(1, shots)
    hits = sum(v for k, v in counts.items() if abs(table[int(k, 2)] - ground) < 1e-9)
    return {
        "shots": shots, "best_bitstring": best_key, "best_bits": bits_from_key(best_key), "best_energy": table[int(best_key, 2)],
        "sampled_mean_energy": mean, "p_optimal": hits / max(1, shots),
    }


def _prepare(model: Any, p: int, seed: int, gammas: Optional[Sequence[float]], betas: Optional[Sequence[float]]) -> Dict[str, Any]:
    ising = as_ising(model)
    info = energy_table(ising)
    if gammas is None or betas is None:
        q = optimize_qaoa(ising, p=p, seed=seed, table_info=info, max_evals=1500)
        gammas, betas = q["gammas"], q["betas"]
    qasm = qaoa_qasm3(ising, p=len(gammas), gammas=list(gammas), betas=list(betas))
    return {"ising": ising, "info": info, "gammas": list(gammas), "betas": list(betas), "qasm": qasm}


def dry_run(model: Any, p: int = 1, shots: int = 4000, seed: int = 1, gammas: Optional[Sequence[float]] = None,
            betas: Optional[Sequence[float]] = None, errors: Mapping[str, float] = HERON_ASSUMED_ERRORS,
            backend: str = HERON_R2_BACKENDS[0]) -> Dict[str, Any]:
    """Rehearse a Heron r2 run locally (see the module docstring). n <= 7."""
    t0 = now()
    prep = _prepare(model, p, seed, gammas, betas)
    n = prep["ising"].n
    program = parse_qasm3(prep["qasm"])["program"]
    native = to_heron_native(program["ops"])
    # Verify the native rewrite against the logical circuit before trusting it.
    ideal_probs = simulate_qasm3(prep["qasm"])["probs"]
    check = DensityMatrix(n)
    for op in native:
        check.apply(op)
    rewrite_error = max(abs(a - b) for a, b in zip(check.diagonal(), ideal_probs))
    if rewrite_error > 1e-9:
        raise RuntimeError(f"native rewrite does not reproduce the logical circuit (max deviation {rewrite_error})")
    state = DensityMatrix(n)
    for op in native:
        # rz is a virtual (frame-change) gate on IBM hardware: no error is applied to it
        state.apply(op, 0.0 if op["gate"] == "rz" else errors["p1"], errors["p2"])
    probs = apply_readout_error(state.diagonal(), n, errors["readout"])
    rng = make_rng(seed)
    cdf: List[float] = []
    acc = 0.0
    for pr in probs:
        acc += pr
        cdf.append(acc)
    counts: Dict[str, int] = {}
    for _ in range(shots):
        u = rng.next() * acc
        lo, hi = 0, len(cdf) - 1
        while lo < hi:
            mid = (lo + hi) // 2
            if cdf[mid] < u:
                lo = mid + 1
            else:
                hi = mid
        key = key_from_code(lo, n)
        counts[key] = counts.get(key, 0) + 1
    table = prep["info"]["table"]
    stats = circuit_stats(native, n)
    return {
        "mode": "dry-run",
        "backend": backend,
        "note": "assumed typical Heron-class error rates, not device calibration data; layout and routing are not modelled",
        "num_qubits": n,
        "gammas": prep["gammas"],
        "betas": prep["betas"],
        "logical_qasm": prep["qasm"],
        "native_qasm": native_qasm(native, n),
        "native_stats": stats,
        "rewrite_max_deviation": rewrite_error,
        "errors": dict(errors),
        "estimated_success": estimated_success(stats, n, errors),
        "expected_energy_noisy": sum(pr * e for pr, e in zip(probs, table)),
        "expected_energy_ideal": sum(pr * e for pr, e in zip(ideal_probs, table)),
        "ground_energy": prep["info"]["min"],
        "counts": dict(sorted(counts.items(), key=lambda kv: -kv[1])),
        **_summarise(counts, table, prep["info"]["min"]),
        "elapsed_ms": now() - t0,
    }


def run_on_ibm(model: Any, backend: str = HERON_R2_BACKENDS[0], p: int = 1, shots: int = 4000, seed: int = 1,
               gammas: Optional[Sequence[float]] = None, betas: Optional[Sequence[float]] = None,
               token: Optional[str] = None, channel: Optional[str] = None, instance: Optional[str] = None,
               optimization_level: int = 3) -> Dict[str, Any]:
    """Submit to IBM Quantum with qiskit-ibm-runtime SamplerV2 and return the counts."""
    token = token or os.environ.get(TOKEN_ENV)
    if not token:
        raise RuntimeError(f"set the {TOKEN_ENV} environment variable or use --dry-run")
    try:
        from qiskit.transpiler.preset_passmanagers import generate_preset_pass_manager  # noqa: PLC0415
        from qiskit_ibm_runtime import QiskitRuntimeService, SamplerV2  # noqa: PLC0415
    except ImportError as err:
        raise ImportError('hardware runs need qiskit and qiskit-ibm-runtime: pip install "quboforge[ibm]"') from err
    from .ecosystem import to_qiskit_circuit  # noqa: PLC0415

    t0 = now()
    prep = _prepare(model, p, seed, gammas, betas)
    kwargs: Dict[str, Any] = {"channel": channel or os.environ.get("IBM_QUANTUM_CHANNEL", "ibm_quantum_platform"), "token": token}
    if instance or os.environ.get("IBM_QUANTUM_INSTANCE"):
        kwargs["instance"] = instance or os.environ.get("IBM_QUANTUM_INSTANCE")
    service = QiskitRuntimeService(**kwargs)
    device = service.backend(backend)
    circuit = to_qiskit_circuit(prep["qasm"])
    isa = generate_preset_pass_manager(backend=device, optimization_level=optimization_level).run(circuit)
    job = SamplerV2(mode=device).run([isa], shots=shots)
    result = job.result()
    counts = result[0].data.c.get_counts()
    ops = isa.count_ops()
    two_q = sum(v for g, v in ops.items() if g in ("cz", "ecr", "cx", "rzz"))
    return {
        "mode": "hardware",
        "backend": backend,
        "job_id": job.job_id(),
        "num_qubits": prep["ising"].n,
        "gammas": prep["gammas"],
        "betas": prep["betas"],
        "logical_qasm": prep["qasm"],
        "transpiled": {"depth": isa.depth(), "two_qubit_gates": two_q, "count_ops": {k: int(v) for k, v in ops.items()}},
        "ground_energy": prep["info"]["min"],
        "counts": dict(sorted(counts.items(), key=lambda kv: -kv[1])),
        **_summarise(counts, prep["info"]["table"], prep["info"]["min"]),
        "elapsed_ms": now() - t0,
    }


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m quboforge.ibm_runtime", description=__doc__.split("\n")[0])
    parser.add_argument("--dry-run", action="store_true", help="simulate locally with assumed Heron-class noise")
    parser.add_argument("--backend", default=HERON_R2_BACKENDS[0], help=f"IBM backend name (Heron r2: {', '.join(HERON_R2_BACKENDS)})")
    parser.add_argument("--nodes", type=int, default=6, help="random 3-regular Max-Cut graph size (even)")
    parser.add_argument("--graph-seed", type=int, default=3)
    parser.add_argument("--p", type=int, default=1, help="QAOA depth")
    parser.add_argument("--shots", type=int, default=4000)
    parser.add_argument("--seed", type=int, default=1)
    args = parser.parse_args(argv)
    model = max_cut_to_ising(random_regular_graph(args.nodes, 3, args.graph_seed))
    try:
        if args.dry_run:
            out = dry_run(model, p=args.p, shots=args.shots, seed=args.seed, backend=args.backend)
        else:
            out = run_on_ibm(model, backend=args.backend, p=args.p, shots=args.shots, seed=args.seed)
    except (RuntimeError, ImportError, ValueError) as err:
        print(f"error: {err}", file=sys.stderr)
        return 2
    print(json.dumps(out, indent=2))
    return 0


__all__ = (
    "HERON_R2_BACKENDS", "HERON_NATIVE_GATES", "HERON_ASSUMED_ERRORS", "TOKEN_ENV", "to_heron_native",
    "native_qasm", "circuit_stats", "estimated_success", "bits_from_key", "key_from_code", "dry_run",
    "run_on_ibm", "main",
)

if __name__ == "__main__":
    raise SystemExit(main())

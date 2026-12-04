# SPDX-License-Identifier: Apache-2.0
"""Noisy QAOA and zero-noise extrapolation (mirror of src/noise_mitigation.mjs).

Built-in path (standard library only)
    The OpenQASM 3 circuit is executed on an exact density matrix (n <= 7 in
    pure Python) with gate-level depolarizing noise:
        after a 1-qubit gate: rho -> (1 - 4 p1 / 3) rho + (4 p1 / 3) Tr_q(rho) (x) I / 2
        after a 2-qubit gate: rho -> (1 - 16 p2 / 15) rho + (16 p2 / 15) Tr_ab(rho) (x) I / 4
    i.e. the uniform Pauli channel with total error probability p1 (p2). Noise is
    scaled by unitary gate folding G -> G (G^dagger G)^k, lambda = 2k + 1, and
    extrapolated to lambda = 0 with Richardson (Lagrange) extrapolation.

Mitiq path (optional: pip install "quboforge[mitiq]", i.e. mitiq and cirq)
    run_with_mitiq() builds the same circuit in Cirq, attaches the same
    depolarizing channels after every gate inside the executor, and calls
    mitiq.zne.execute_with_zne with a RichardsonFactory and
    fold_gates_at_random, so both paths can be compared on one instance.
"""

from __future__ import annotations

import cmath
import math
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

from .quantum_bridge import energy_table, optimize_qaoa, parse_qasm3, qaoa_qasm3
from .qubo_ising import as_ising
from .rng import now

MAX_DENSITY_QUBITS = 7

Op = Dict[str, Any]
_R = 1.0 / math.sqrt(2.0)


def _matrix1(gate: str, params: Sequence[float]) -> Tuple[complex, complex, complex, complex]:
    t = float(params[0]) if params else 0.0
    c = math.cos(t / 2.0)
    s = math.sin(t / 2.0)
    table: Dict[str, Tuple[complex, complex, complex, complex]] = {
        "h": (_R, _R, _R, -_R),
        "x": (0, 1, 1, 0),
        "y": (0, -1j, 1j, 0),
        "z": (1, 0, 0, -1),
        "s": (1, 0, 0, 1j),
        "sdg": (1, 0, 0, -1j),
        "sx": (0.5 + 0.5j, 0.5 - 0.5j, 0.5 - 0.5j, 0.5 + 0.5j),
        "sxdg": (0.5 - 0.5j, 0.5 + 0.5j, 0.5 + 0.5j, 0.5 - 0.5j),
        "rx": (c, -1j * s, -1j * s, c),
        "ry": (c, -s, s, c),
        "rz": (complex(c, -s), 0, 0, complex(c, s)),
        "p": (1, 0, 0, cmath.exp(1j * t)),
    }
    if gate not in table:
        raise ValueError(f'noise model: no matrix for gate "{gate}"')
    a, b, cc, d = table[gate]
    return complex(a), complex(b), complex(cc), complex(d)


_SELF_INVERSE = {"h", "x", "y", "z", "cx", "cz"}
_INVERSE_NAME = {"s": "sdg", "sdg": "s", "sx": "sxdg", "sxdg": "sx"}


def inverse_op(op: Mapping[str, Any]) -> Op:
    gate = op["gate"]
    if gate in _SELF_INVERSE:
        return dict(op)
    if gate in _INVERSE_NAME:
        return dict(op, gate=_INVERSE_NAME[gate])
    if gate in ("rx", "ry", "rz", "p"):
        return dict(op, params=[-v for v in op["params"]])
    raise ValueError(f'noise model: cannot invert gate "{gate}"')


def fold_gates(ops: Sequence[Mapping[str, Any]], scale: int) -> List[Op]:
    """Unitary folding G -> G (G^dagger G)^k with scale = 2k + 1."""
    if not (isinstance(scale, int) and scale >= 1 and scale % 2 == 1):
        raise ValueError(f"gate folding needs an odd integer scale factor, got {scale}")
    k = (scale - 1) // 2
    out: List[Op] = []
    for op in ops:
        out.append(dict(op))
        for _ in range(k):
            out.append(inverse_op(op))
            out.append(dict(op))
    return out


# ------------------------------------------------------------ density matrix


class DensityMatrix:
    """Row-major complex density matrix of n qubits (index bit i = qubit i)."""

    def __init__(self, n: int, max_qubits: int = MAX_DENSITY_QUBITS) -> None:
        if n > max_qubits:
            raise ValueError(f"density matrix simulation is limited to {max_qubits} qubits in pure Python (got {n})")
        self.n = n
        self.dim = 1 << n
        self.rho: List[complex] = [0j] * (self.dim * self.dim)
        self.rho[0] = 1 + 0j

    def apply_unitary1(self, q: int, m: Tuple[complex, complex, complex, complex]) -> None:
        a, b, c, d = m
        rho, dim, bit = self.rho, self.dim, 1 << q
        for col in range(dim):
            for r0 in range(dim):
                if r0 & bit:
                    continue
                i0 = r0 * dim + col
                i1 = (r0 | bit) * dim + col
                u, v = rho[i0], rho[i1]
                rho[i0] = a * u + b * v
                rho[i1] = c * u + d * v
        ac, bc, cc, dc = a.conjugate(), b.conjugate(), c.conjugate(), d.conjugate()
        for r in range(dim):
            row = r * dim
            for c0 in range(dim):
                if c0 & bit:
                    continue
                i0 = row + c0
                i1 = row + (c0 | bit)
                u, v = rho[i0], rho[i1]
                rho[i0] = u * ac + v * bc
                rho[i1] = u * cc + v * dc

    def apply_cx(self, control: int, target: int) -> None:
        rho, dim = self.rho, self.dim
        cb, tb = 1 << control, 1 << target
        for r in range(dim):
            if not (r & cb) or (r & tb):
                continue
            r2 = r | tb
            for c in range(dim):
                i, j = r * dim + c, r2 * dim + c
                rho[i], rho[j] = rho[j], rho[i]
        for c in range(dim):
            if not (c & cb) or (c & tb):
                continue
            c2 = c | tb
            for r in range(dim):
                i, j = r * dim + c, r * dim + c2
                rho[i], rho[j] = rho[j], rho[i]

    def apply_cz(self, a: int, b: int) -> None:
        rho, dim = self.rho, self.dim
        mask = (1 << a) | (1 << b)
        for r in range(dim):
            sr = (r & mask) == mask
            for c in range(dim):
                if sr != ((c & mask) == mask):
                    rho[r * dim + c] = -rho[r * dim + c]

    def depolarize1(self, q: int, lam: float) -> None:
        if not lam > 0:
            return
        rho, dim, bit = self.rho, self.dim, 1 << q
        keep = 1.0 - lam
        for r0 in range(dim):
            if r0 & bit:
                continue
            r1 = r0 | bit
            for c0 in range(dim):
                if c0 & bit:
                    continue
                c1 = c0 | bit
                i00, i11, i01, i10 = r0 * dim + c0, r1 * dim + c1, r0 * dim + c1, r1 * dim + c0
                avg = 0.5 * (rho[i00] + rho[i11])
                rho[i00] = keep * rho[i00] + lam * avg
                rho[i11] = keep * rho[i11] + lam * avg
                rho[i01] *= keep
                rho[i10] *= keep

    def depolarize2(self, a: int, b: int, lam: float) -> None:
        if not lam > 0:
            return
        rho, dim = self.rho, self.dim
        ba, bb = 1 << a, 1 << b
        subs = (0, ba, bb, ba | bb)
        keep = 1.0 - lam
        for r0 in range(dim):
            if r0 & ba or r0 & bb:
                continue
            for c0 in range(dim):
                if c0 & ba or c0 & bb:
                    continue
                avg = 0.25 * sum(rho[(r0 | s) * dim + (c0 | s)] for s in subs)
                for sr in subs:
                    for sc in subs:
                        idx = (r0 | sr) * dim + (c0 | sc)
                        rho[idx] = keep * rho[idx] + lam * avg if sr == sc else keep * rho[idx]

    def apply(self, op: Mapping[str, Any], p1: float = 0.0, p2: float = 0.0) -> None:
        gate, qubits = op["gate"], op["qubits"]
        if gate in ("cx", "cz"):
            if gate == "cx":
                self.apply_cx(qubits[0], qubits[1])
            else:
                self.apply_cz(qubits[0], qubits[1])
            self.depolarize2(qubits[0], qubits[1], 16.0 * p2 / 15.0)
        else:
            self.apply_unitary1(qubits[0], _matrix1(gate, op.get("params") or []))
            self.depolarize1(qubits[0], 4.0 * p1 / 3.0)

    def diagonal(self) -> List[float]:
        return [max(0.0, self.rho[z * self.dim + z].real) for z in range(self.dim)]

    def trace(self) -> float:
        return sum(self.rho[z * self.dim + z].real for z in range(self.dim))


def apply_readout_error(probs: Sequence[float], n: int, e: float) -> List[float]:
    """Symmetric readout error: every measured bit flips with probability e."""
    cur = list(probs)
    if not e > 0:
        return cur
    for q in range(n):
        bit = 1 << q
        cur = [(1 - e) * cur[z] + e * cur[z ^ bit] for z in range(len(cur))]
    return cur


def simulate_noisy_ops(ops: Sequence[Mapping[str, Any]], n: int, p1: float = 0.0, p2: float = 0.0,
                       readout: float = 0.0, scale: int = 1, max_qubits: int = MAX_DENSITY_QUBITS) -> Dict[str, Any]:
    """Run a list of {gate, params, qubits} operations with depolarizing noise, folded by `scale`."""
    state = DensityMatrix(n, max_qubits)
    folded = fold_gates(ops, scale)
    for op in folded:
        state.apply(op, p1, p2)
    probs = apply_readout_error(state.diagonal(), n, readout)
    return {
        "num_qubits": n, "probs": probs, "trace": state.trace(), "gates": len(folded),
        "two_qubit_gates": sum(1 for o in folded if len(o["qubits"]) == 2),
    }


def simulate_noisy_qasm(text: str, p1: float = 0.0, p2: float = 0.0, readout: float = 0.0, scale: int = 1,
                        inputs: Optional[Mapping[str, float]] = None) -> Dict[str, Any]:
    parsed = parse_qasm3(text, inputs)
    if not parsed["ok"]:
        raise ValueError("invalid OpenQASM 3 program: " + "; ".join(parsed["errors"]))
    program = parsed["program"]
    return simulate_noisy_ops(program["ops"], program["num_qubits"], p1, p2, readout, scale)


# ---------------------------------------------------------------- extrapolation


def richardson_extrapolate(scales: Sequence[float], values: Sequence[float]) -> float:
    if len(scales) != len(values) or not scales:
        raise ValueError("richardson: scales and values must have the same non-zero length")
    total = 0.0
    for k, sk in enumerate(scales):
        w = 1.0
        for j, sj in enumerate(scales):
            if j == k:
                continue
            if sj == sk:
                raise ValueError("richardson: scale factors must be distinct")
            w *= sj / (sj - sk)
        total += w * values[k]
    return total


def linear_extrapolate(scales: Sequence[float], values: Sequence[float]) -> float:
    m = len(scales)
    if m < 2:
        return float(values[0])
    mx = sum(scales) / m
    my = sum(values) / m
    sxx = sum((s - mx) ** 2 for s in scales)
    sxy = sum((s - mx) * (v - my) for s, v in zip(scales, values))
    slope = sxy / sxx if sxx > 0 else 0.0
    return my - slope * mx


def zne_qaoa(
    model: Any,
    p: int = 1,
    seed: int = 1,
    p1: float = 0.001,
    p2: float = 0.01,
    readout: float = 0.0,
    scales: Sequence[int] = (1, 3, 5),
    gammas: Optional[Sequence[float]] = None,
    betas: Optional[Sequence[float]] = None,
    max_evals: int = 1500,
) -> Dict[str, Any]:
    """Optimise QAOA on the ideal statevector, run it noisy at each scale and extrapolate."""
    t0 = now()
    ising = as_ising(model)
    if ising.n > MAX_DENSITY_QUBITS:
        raise ValueError(f"ZNE in pure Python is limited to {MAX_DENSITY_QUBITS} qubits (got {ising.n})")
    info = energy_table(ising)
    table = info["table"]
    if gammas is not None and betas is not None:
        p = len(gammas)
        qasm = qaoa_qasm3(ising, p=p, gammas=list(gammas), betas=list(betas))
        exact = simulate_noisy_qasm(qasm)
        ideal = sum(pr * e for pr, e in zip(exact["probs"], table))
    else:
        q = optimize_qaoa(ising, p=p, seed=seed, max_evals=max_evals, table_info=info)
        gammas, betas, qasm, ideal = q["gammas"], q["betas"], q["qasm"], q["expectation"]
    noisy = []
    for scale in scales:
        run = simulate_noisy_qasm(qasm, p1=p1, p2=p2, readout=readout, scale=int(scale))
        noisy.append({
            "scale": int(scale), "expectation": sum(pr * e for pr, e in zip(run["probs"], table)),
            "gates": run["gates"], "two_qubit_gates": run["two_qubit_gates"],
        })
    values = [r["expectation"] for r in noisy]
    rich = richardson_extrapolate(list(scales), values)
    lin = linear_extrapolate(list(scales), values)
    return {
        "num_qubits": ising.n, "p": p, "gammas": list(gammas), "betas": list(betas), "qasm": qasm,
        "noise": {"p1": p1, "p2": p2, "readout": readout}, "scales": [int(s) for s in scales],
        "ideal": ideal, "mixed": sum(table) / len(table), "ground_energy": info["min"], "noisy": noisy,
        "zne": {"richardson": rich, "linear": lin},
        "errors": {"unmitigated": abs(values[0] - ideal), "richardson": abs(rich - ideal), "linear": abs(lin - ideal)},
        "elapsed_ms": now() - t0,
    }


# ------------------------------------------------------------------ Mitiq


def mitiq_available() -> bool:
    try:
        import cirq  # noqa: F401, PLC0415
        import mitiq  # noqa: F401, PLC0415
    except ImportError:
        return False
    return True


def run_with_mitiq(
    model: Any,
    gammas: Sequence[float],
    betas: Sequence[float],
    p1: float = 0.001,
    p2: float = 0.01,
    scales: Sequence[float] = (1, 3, 5),
) -> Dict[str, Any]:
    """Same experiment through Mitiq: Cirq circuit, noisy density-matrix executor,
    RichardsonFactory and fold_gates_at_random. Requires mitiq and cirq."""
    if not mitiq_available():
        raise ImportError('run_with_mitiq requires mitiq and cirq: pip install "quboforge[mitiq]"')
    import cirq  # noqa: PLC0415
    import mitiq  # noqa: PLC0415
    from mitiq import zne  # noqa: PLC0415
    from mitiq.zne.inference import RichardsonFactory  # noqa: PLC0415
    from mitiq.zne.scaling import fold_gates_at_random  # noqa: PLC0415

    from .ecosystem import to_cirq_circuit  # noqa: PLC0415

    ising = as_ising(model)
    table = energy_table(ising)["table"]
    qasm = qaoa_qasm3(ising, p=len(gammas), gammas=list(gammas), betas=list(betas), measure=False)
    circuit, qubits = to_cirq_circuit(qasm)
    n = len(qubits)

    def noisy(circ: Any) -> Any:
        ops = []
        for op in circ.all_operations():
            ops.append(op)
            if len(op.qubits) == 1 and p1 > 0:
                ops.append(cirq.depolarize(p1).on(*op.qubits))
            elif len(op.qubits) == 2 and p2 > 0:
                ops.append(cirq.depolarize(p2, n_qubits=2).on(*op.qubits))
        return cirq.Circuit(ops)

    def expectation(circ: Any) -> float:
        rho = cirq.DensityMatrixSimulator().simulate(circ, qubit_order=qubits).final_density_matrix
        total = 0.0
        for z in range(1 << n):
            idx = sum(((z >> i) & 1) << (n - 1 - i) for i in range(n))  # Cirq is big-endian
            total += float(rho[idx, idx].real) * table[z]
        return total

    def executor(circ: Any) -> float:
        return expectation(noisy(circ))

    ideal = expectation(circuit)
    unmitigated = executor(circuit)
    mitigated = zne.execute_with_zne(
        circuit,
        executor,
        factory=RichardsonFactory(scale_factors=list(scales)),
        scale_noise=fold_gates_at_random,
    )
    return {
        "mitiq_version": getattr(mitiq, "__version__", "unknown"),
        "ideal": ideal,
        "unmitigated": unmitigated,
        "mitigated": float(mitigated),
        "scales": list(scales),
        "errors": {"unmitigated": abs(unmitigated - ideal), "mitigated": abs(float(mitigated) - ideal)},
    }


__all__ = (
    "MAX_DENSITY_QUBITS", "DensityMatrix", "inverse_op", "fold_gates", "apply_readout_error",
    "simulate_noisy_ops", "simulate_noisy_qasm", "richardson_extrapolate", "linear_extrapolate",
    "zne_qaoa", "mitiq_available", "run_with_mitiq",
)

# SPDX-License-Identifier: Apache-2.0
"""Bridges to the wider quantum software ecosystem.

Every function that needs a third-party package imports it lazily, so the core
package keeps zero mandatory dependencies. The dictionary converters are pure
Python and always available; the object converters need the named package.

    D-Wave Ocean (dimod)   qubo_to_dimod_dict / ising_to_dimod_dict (pure)
                           to_dimod_bqm / from_dimod_bqm             (dimod)
    Cirq                   to_cirq_circuit                           (cirq)
    Qiskit                 to_qiskit_circuit                         (qiskit)
    OpenQASM 3.0           to_openqasm3 (pure, same emitter as the web lab)

Sign conventions: quboforge Ising energies are E = -1/2 s^T J s - h^T s + c,
dimod uses E = sum_i h'_i s_i + sum_{i<j} J'_ij s_i s_j + c, hence
h' = -h and J'_ij = -J_ij for i < j.
"""

from __future__ import annotations

import importlib
import importlib.util
import math
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

from .quantum_bridge import parse_qasm3, qaoa_qasm3
from .qubo_ising import Qubo, as_ising, qubo_from_dict

OPTIONAL_PACKAGES = ("numpy", "mitiq", "cirq", "qiskit", "qiskit_ibm_runtime", "dimod", "pennylane")


def optional_packages() -> Dict[str, bool]:
    """Which optional integrations can be used in this environment."""
    out: Dict[str, bool] = {}
    for name in OPTIONAL_PACKAGES:
        try:
            out[name] = importlib.util.find_spec(name) is not None
        except (ImportError, ValueError):
            out[name] = False
    return out


def _require(name: str, extra: str) -> Any:
    try:
        return importlib.import_module(name)
    except ImportError as err:
        raise ImportError(f'{name} is not installed: pip install "quboforge[{extra}]"') from err


# ------------------------------------------------------------------- dimod


def qubo_to_dimod_dict(qubo: Qubo) -> Tuple[Dict[int, float], Dict[Tuple[int, int], float], float]:
    """(linear, quadratic, offset) of a BINARY BinaryQuadraticModel with the same energy."""
    n, Q = qubo.n, qubo.Q
    linear = {i: float(Q[i * n + i]) for i in range(n) if Q[i * n + i] != 0}
    quadratic: Dict[Tuple[int, int], float] = {}
    for i in range(n):
        for j in range(i + 1, n):
            w = Q[i * n + j] + Q[j * n + i]
            if w != 0:
                quadratic[(i, j)] = float(w)
    return linear, quadratic, float(qubo.offset)


def ising_to_dimod_dict(model: Any) -> Tuple[Dict[int, float], Dict[Tuple[int, int], float], float]:
    """(h', J', offset) of a SPIN BinaryQuadraticModel with the same energy."""
    ising = as_ising(model)
    n, J, h = ising.n, ising.J, ising.h
    linear = {i: -float(h[i]) for i in range(n) if h[i] != 0}
    quadratic: Dict[Tuple[int, int], float] = {}
    for i in range(n):
        for j in range(i + 1, n):
            w = -0.5 * (J[i * n + j] + J[j * n + i])
            if w != 0:
                quadratic[(i, j)] = w
    return linear, quadratic, float(ising.offset)


def dimod_energy(linear: Mapping[int, float], quadratic: Mapping[Tuple[int, int], float], offset: float,
                 sample: Sequence[int]) -> float:
    """Energy of a sample in the dimod convention (pure Python helper used by the tests)."""
    e = offset
    for i, w in linear.items():
        e += w * sample[i]
    for (i, j), w in quadratic.items():
        e += w * sample[i] * sample[j]
    return e


def to_dimod_bqm(model: Any) -> Any:
    """dimod.BinaryQuadraticModel: BINARY for a Qubo, SPIN for an Ising model."""
    dimod = _require("dimod", "dwave")
    if isinstance(model, Qubo):
        lin, quad, off = qubo_to_dimod_dict(model)
        return dimod.BinaryQuadraticModel(lin, quad, off, dimod.BINARY)
    lin, quad, off = ising_to_dimod_dict(model)
    return dimod.BinaryQuadraticModel(lin, quad, off, dimod.SPIN)


def from_dimod_bqm(bqm: Any) -> Qubo:
    """Qubo from any dimod BQM whose variables are the integers 0..n-1."""
    q, offset = bqm.to_qubo()
    labels = sorted(set(bqm.variables))
    if labels != list(range(len(labels))):
        raise ValueError("from_dimod_bqm: relabel the variables to 0..n-1 first (bqm.relabel_variables)")
    return qubo_from_dict({(int(i), int(j)): float(w) for (i, j), w in q.items()}, n=len(labels), offset=float(offset))


# ---------------------------------------------------------------- circuits


def to_openqasm3(model: Any, p: int = 1, gammas: Optional[Sequence[float]] = None,
                 betas: Optional[Sequence[float]] = None, measure: bool = True) -> str:
    """OpenQASM 3.0 QAOA circuit (identical to the web lab and the JavaScript emitter)."""
    return qaoa_qasm3(model, p=p, gammas=list(gammas) if gammas is not None else None,
                      betas=list(betas) if betas is not None else None, measure=measure)


def _program(qasm: str, inputs: Optional[Mapping[str, float]]) -> Dict[str, Any]:
    parsed = parse_qasm3(qasm, inputs)
    if not parsed["ok"]:
        raise ValueError("invalid OpenQASM 3 program: " + "; ".join(parsed["errors"]))
    return parsed["program"]


def to_cirq_circuit(qasm: str, inputs: Optional[Mapping[str, float]] = None) -> Tuple[Any, List[Any]]:
    """(cirq.Circuit, qubits) for the OpenQASM 3 subset emitted by quboforge; qubit i = LineQubit(i)."""
    cirq = _require("cirq", "mitiq")
    program = _program(qasm, inputs)
    qubits = cirq.LineQubit.range(program["num_qubits"])
    fixed = {"h": cirq.H, "x": cirq.X, "y": cirq.Y, "z": cirq.Z, "s": cirq.S, "sdg": cirq.S ** -1,
             "sx": cirq.XPowGate(exponent=0.5), "cx": cirq.CNOT, "cz": cirq.CZ}
    ops = []
    for op in program["ops"]:
        gate, params, qs = op["gate"], op["params"], [qubits[q] for q in op["qubits"]]
        if gate in fixed:
            ops.append(fixed[gate].on(*qs))
        elif gate == "rx":
            ops.append(cirq.rx(params[0]).on(*qs))
        elif gate == "ry":
            ops.append(cirq.ry(params[0]).on(*qs))
        elif gate == "rz":
            ops.append(cirq.rz(params[0]).on(*qs))
        elif gate == "p":
            ops.append(cirq.ZPowGate(exponent=params[0] / math.pi).on(*qs))
        else:
            raise ValueError(f'to_cirq_circuit: unsupported gate "{gate}"')
    if program["measures"]:
        ops.append(cirq.measure(*[qubits[m["qubit"]] for m in program["measures"]], key="c"))
    return cirq.Circuit(ops), qubits


def to_qiskit_circuit(qasm: str, inputs: Optional[Mapping[str, float]] = None) -> Any:
    """qiskit.QuantumCircuit for the emitted subset; measured bit c[i] holds qubit i."""
    qiskit = _require("qiskit", "ibm")
    program = _program(qasm, inputs)
    n = program["num_qubits"]
    qc = qiskit.QuantumCircuit(n, max(n, program["num_bits"]))
    for op in program["ops"]:
        gate, params, qs = op["gate"], op["params"], op["qubits"]
        getattr(qc, gate)(*params, *qs)
    for m in program["measures"]:
        qc.measure(m["qubit"], m["bit"])
    return qc


__all__ = (
    "OPTIONAL_PACKAGES", "optional_packages", "qubo_to_dimod_dict", "ising_to_dimod_dict", "dimod_energy",
    "to_dimod_bqm", "from_dimod_bqm", "to_openqasm3", "to_cirq_circuit", "to_qiskit_circuit",
)

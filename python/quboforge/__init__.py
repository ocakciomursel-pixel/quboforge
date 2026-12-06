# SPDX-License-Identifier: Apache-2.0
"""quboforge: quantum-inspired combinatorial optimisation engine (pure Python, stdlib only).

Discrete / ballistic simulated bifurcation (optional NumPy batch kernel),
classical baselines, an OpenQASM 3.0 QAOA bridge with an exact statevector
simulator, noisy density-matrix QAOA with zero-noise extrapolation (Mitiq
bridge), an IBM Quantum Heron r2 runner, Cirq / dimod / Qiskit bridges and five
industrial compilers (2D cutting stock, CVRP, shift rostering, 3D loading,
energy arbitrage). Optional integrations are imported lazily.
"""

from __future__ import annotations

from typing import Any, Dict

from . import baselines, compilers, ecosystem, ibm_runtime, mitiq_bridge, quantum_bridge, qubo_ising, rng, sb
from .mitiq_bridge import zne_qaoa
from .baselines import brute_force, greedy, simulated_annealing, tabu_search
from .quantum_bridge import (
    MAX_STATEVECTOR_QUBITS,
    energy_table,
    ising_to_pauli,
    optimize_qaoa,
    parse_qasm3,
    probabilities,
    qaoa_expectation,
    qaoa_qasm3,
    qaoa_statevector,
    simulate_qasm3,
    to_pennylane,
    to_qiskit,
    validate_qasm3,
)
from .qubo_ising import (
    Csr,
    Graph,
    Ising,
    Qubo,
    as_ising,
    bits_to_spins,
    create_ising,
    create_qubo,
    cut_value,
    energy_from_fields,
    ising_energy,
    ising_to_qubo,
    local_fields,
    max_cut_to_ising,
    parse_dimacs,
    parse_qplib,
    qubo_energy,
    qubo_from_dict,
    qubo_from_matrix,
    qubo_to_dict,
    qubo_to_ising,
    random_graph,
    random_regular_graph,
    spins_to_bits,
    to_csr,
    to_dimacs,
    to_qplib,
    verify_equivalence,
)
from .rng import Rng, make_rng
from .sb import (
    SCHEDULES,
    auto_c0,
    bsb,
    dsb,
    polish_1opt,
    simulated_bifurcation,
    spectral_radius,
    stable_c0,
)

__version__ = "0.4.0"

SOLVERS = ("dsb", "bsb", "sa", "tabu", "greedy", "bruteforce", "qaoa")


def solve(model: Any, solver: str = "dsb", **opts: Any) -> Dict[str, Any]:
    """Uniform front door: solve a QUBO or Ising model with any solver.

    Returns the solver result dict extended with `x` (bits). `energy` is the
    objective value in both the QUBO and the Ising picture.
    """
    ising = as_ising(model)
    name = (solver or "dsb").lower()
    if name in ("dsb", "bsb"):
        opts["mode"] = name
        result = simulated_bifurcation(ising, **opts)
    elif name == "sa":
        result = simulated_annealing(ising, **opts)
    elif name == "tabu":
        result = tabu_search(ising, **opts)
    elif name == "greedy":
        result = greedy(ising, **opts)
    elif name == "bruteforce":
        result = brute_force(ising)
    elif name == "qaoa":
        result = optimize_qaoa(ising, **opts)
        spins = [1 if b else -1 for b in result["best_sample"]["bits"]]
        result["spins"] = spins
        result["energy"] = ising_energy(ising, spins)
    else:
        raise ValueError(f'unknown solver "{solver}" (expected one of {", ".join(SOLVERS)})')
    result["x"] = spins_to_bits(result["spins"])
    return result


__all__ = (
    "__version__", "SOLVERS", "solve", "zne_qaoa",
    "baselines", "compilers", "ecosystem", "ibm_runtime", "mitiq_bridge", "quantum_bridge", "qubo_ising", "rng", "sb",
    "Qubo", "Ising", "Graph", "Csr", "Rng", "make_rng",
    "create_qubo", "create_ising", "qubo_from_matrix", "qubo_from_dict", "qubo_to_dict",
    "qubo_energy", "ising_energy", "spins_to_bits", "bits_to_spins", "qubo_to_ising",
    "ising_to_qubo", "as_ising", "verify_equivalence", "to_csr", "local_fields",
    "energy_from_fields", "parse_dimacs", "to_dimacs", "max_cut_to_ising", "cut_value",
    "random_graph", "random_regular_graph", "parse_qplib", "to_qplib",
    "SCHEDULES", "auto_c0", "spectral_radius", "stable_c0", "polish_1opt",
    "simulated_bifurcation", "dsb", "bsb",
    "simulated_annealing", "tabu_search", "greedy", "brute_force",
    "MAX_STATEVECTOR_QUBITS", "ising_to_pauli", "qaoa_qasm3", "energy_table",
    "qaoa_statevector", "probabilities", "qaoa_expectation", "optimize_qaoa",
    "parse_qasm3", "validate_qasm3", "simulate_qasm3", "to_qiskit", "to_pennylane",
)

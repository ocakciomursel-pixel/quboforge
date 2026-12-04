# SPDX-License-Identifier: Apache-2.0
"""Exact bounded SVP QUBO and LLL on integer column bases, with local solver comparisons."""

from itertools import product
from math import isqrt, log10, sqrt

from ..baselines import simulated_annealing, tabu_search
from ..quantum_bridge import MAX_STATEVECTOR_QUBITS, energy_table, optimize_qaoa, qaoa_qasm3
from ..qubo_ising import create_qubo, qubo_energy, qubo_to_ising, spins_to_bits
from ..rng import make_rng, now
from ..sb import bsb, dsb


def _basis(basis):
    if (not isinstance(basis, (list, tuple)) or not 4 <= len(basis) <= 10 or
            any(not isinstance(row, (list, tuple)) or len(row) != len(basis) or
                any(type(v) is not int or abs(v) >= 2 ** 53 for v in row) for row in basis)):
        raise ValueError("B must be a square integer basis of dimension 4..10")
    return [list(row) for row in basis]


def _bound(m):
    if type(m) is not int or not 1 <= m <= 31:
        raise ValueError("M must be an integer in 1..31")


def _dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def _gram_schmidt(columns):
    """Fraction-free Gram–Schmidt, retaining exact pivots and mu numerators."""
    d = len(columns)
    work = [[_dot(a, b) for b in columns] for a in columns]
    terms = [[0] * d for _ in columns]
    pivots = []
    previous = 1
    for k in range(d):
        pivot = work[k][k]
        if pivot <= 0:
            raise ValueError("B must have full rank")
        pivots.append(pivot)
        for j in range(k + 1, d):
            terms[j][k] = work[j][k]
        for i in range(k + 1, d):
            for j in range(i, d):
                work[i][j] = work[j][i] = (pivot * work[i][j] - terms[i][k] * terms[j][k]) // previous
        previous = pivot
    return pivots, terms


def _metrics(z, vector, norm_squared, determinant):
    norm = sqrt(norm_squared)
    return {"z": list(z), "vector": vector, "norm_squared": norm_squared, "norm": norm,
            "hermite_factor": norm / determinant ** (1 / len(z))}


def lll_reduce(basis):
    """LLL with exact size reduction and delta=3/4. Report the shortest reduced column."""
    start = now()
    columns = list(zip(*_basis(basis)))
    d = len(columns)
    pivots, terms = _gram_schmidt(columns)
    determinant = isqrt(pivots[-1])
    transform = [[int(i == j) for j in range(d)] for i in range(d)]
    swaps, k = 0, 1
    while k < d:
        for j in reversed(range(k)):
            u, pivot = terms[k][j], pivots[j]
            if abs(2 * u) <= pivot:
                continue
            multiple = (2 * abs(u) + pivot) // (2 * pivot)
            if u < 0:
                multiple = -multiple
            columns[k] = [x - multiple * y for x, y in zip(columns[k], columns[j])]
            transform[k] = [x - multiple * y for x, y in zip(transform[k], transform[j])]
            pivots, terms = _gram_schmidt(columns)
        previous = pivots[k - 2] if k >= 2 else 1
        if 4 * pivots[k] * previous >= 3 * pivots[k - 1] ** 2 - 4 * terms[k][k - 1] ** 2:
            k += 1
        else:
            columns[k - 1], columns[k] = columns[k], columns[k - 1]
            transform[k - 1], transform[k] = transform[k], transform[k - 1]
            pivots, terms = _gram_schmidt(columns)
            swaps += 1
            k = max(1, k - 1)
    norms = [_dot(v, v) for v in columns]
    best = min(range(d), key=norms.__getitem__)
    return {**_metrics(transform[best], list(columns[best]), norms[best], determinant),
            "reduced_basis": [list(row) for row in zip(*columns)],
            "transform": [list(row) for row in zip(*transform)], "determinant": determinant,
            "swaps": swaps, "elapsed_ms": now() - start}


def _weights(maximum):
    weights, power = [], 1
    while maximum:
        value = min(power, maximum)
        weights.append(value)
        maximum -= value
        power *= 2
    return weights


def compile_lattice_svp(basis, m=1):
    """Build E=||Bz||²+P(sum(bits)-1-slack)²+P(sum of opposite-sign products)."""
    basis = _basis(basis)
    _bound(m)
    d = len(basis)
    columns = list(zip(*basis))
    determinant = isqrt(_gram_schmidt(columns)[0][-1])
    gram = [[_dot(a, b) for b in columns] for a in columns]
    penalty = 1 + min(gram[i][i] for i in range(d))
    weights = _weights(m)
    variables = list(product(range(d), (1, -1), weights))
    data_bits = len(variables)
    slack_weights = _weights(data_bits - 1)
    count = [1] * data_bits + [-w for w in slack_weights]
    radius = sum((m * sum(map(abs, row))) ** 2 for row in basis)
    if 4 * radius + penalty * ((2 * data_bits) ** 2 + d * len(weights) ** 2) > 2 ** 45:
        raise ValueError("B and M exceed the exact QUBO coefficient budget")
    n = len(count)
    model = create_qubo(n, penalty)
    for i, a in enumerate(count):
        model.Q[i * n + i] = penalty * (a * a - 2 * a)
        if i < data_bits:
            coord_i, sign_i, weight_i = variables[i]
            model.Q[i * n + i] += weight_i ** 2 * gram[coord_i][coord_i]
        for j in range(i + 1, n):
            value = 2 * penalty * a * count[j]
            if j < data_bits:
                coord_j, sign_j, weight_j = variables[j]
                value += 2 * sign_i * sign_j * weight_i * weight_j * gram[coord_i][coord_j]
                if coord_i == coord_j and sign_i != sign_j:
                    value += penalty
            model.Q[i * n + j] = value
    return {"model": model, "ising": qubo_to_ising(model), "basis": basis, "d": d, "m": m,
            "weights": weights, "variables": variables, "data_bits": data_bits,
            "slack_weights": slack_weights, "determinant": determinant, "penalty": penalty,
            "norm_squared_upper_bound": radius}


def decode_lattice_svp(compiled, bits):
    model = compiled["model"]
    if len(bits) != model.n or any(bit not in (0, 1) for bit in bits):
        raise ValueError("Expected a binary assignment of the model width")
    z = [0] * compiled["d"]
    signs = [0] * compiled["d"]
    active, conflict = 0, False
    for bit, (coordinate, sign, weight) in zip(bits, compiled["variables"]):
        if bit:
            conflict |= signs[coordinate] not in (0, sign)
            signs[coordinate] = sign
            z[coordinate] += sign * weight
            active += 1
    slack = _dot(compiled["slack_weights"], bits[compiled["data_bits"]:])
    vector = [_dot(row, z) for row in compiled["basis"]]
    return {**_metrics(z, vector, _dot(vector, vector), compiled["determinant"]),
            "feasible": not conflict and active == 1 + slack, "energy": qubo_energy(model, bits)}


def encode_lattice_svp(compiled, z):
    if (len(z) != compiled["d"] or not any(z) or
            any(type(v) is not int or abs(v) > compiled["m"] for v in z)):
        raise ValueError("z must be nonzero with integer coordinates in [-M, M]")
    bits = [0] * compiled["model"].n

    def encode(value, weights, offset):
        active = 0
        for i in reversed(range(len(weights))):
            if value >= weights[i]:
                bits[offset + i] = 1
                value -= weights[i]
                active += 1
        return active

    weights = compiled["weights"]
    active = sum(encode(abs(v), weights, (2 * i + int(v < 0)) * len(weights)) for i, v in enumerate(z))
    encode(active - 1, compiled["slack_weights"], compiled["data_bits"])
    return bits


def lattice_preset(family="goldstein-mayer", d=4, seed=7):
    """Public Goldstein–Mayer, Ajtai q-ary kernel and homogeneous primal LWE bases."""
    if type(d) is not int or not 4 <= d <= 10:
        raise ValueError("d must be an integer in 4..10")
    if family not in ("goldstein-mayer", "ajtai", "lwe-primal"):
        raise ValueError("Unknown lattice family")
    q, rng = 31, make_rng(seed)
    k = 1 if family == "goldstein-mayer" else d // 2
    lwe = family == "lwe-primal"
    basis = [[0] * d for _ in range(d)]
    for i in range(d):
        basis[i][i] = q if (i >= k if lwe else i < k) else 1
        for j in (range(k) if lwe and i >= k else range(k, d) if not lwe and i < k else ()):
            basis[i][j] = rng.int(q) - (q - 1) // 2
    return {"family": family, "basis": basis, "q": q, "k": k}


def _reference(compiled):
    m, d, basis = compiled["m"], compiled["d"], compiled["basis"]
    if (2 * m + 1) ** d > 100_000:
        return None
    start = now()
    best = float("inf")
    for reversed_z in product(range(-m, m + 1), repeat=d):
        z = reversed_z[::-1]
        if any(z):
            vector = [_dot(row, z) for row in basis]
            norm2 = _dot(vector, vector)
            if norm2 < best:
                best, winner, shortest = norm2, z, vector
    return {**_metrics(winner, shortest, best, compiled["determinant"]), "elapsed_ms": now() - start}


def _barrier(compiled, reference, table):
    lower = max(0, compiled["penalty"] - reference["norm_squared"])
    if table is None:
        return {"lower_bound": lower, "exact": None}
    start = sum(b << i for i, b in enumerate(encode_lattice_svp(compiled, reference["z"])))
    finish = sum(b << i for i, b in enumerate(encode_lattice_svp(compiled, [-v for v in reference["z"]])))
    heights = sorted(set(table))
    flips = [1 << i for i in range(compiled["model"].n)]
    lo, hi = 0, len(heights) - 1
    while lo < hi:
        mid = (lo + hi) // 2
        height = heights[mid]
        if table[start] > height:
            lo = mid + 1
            continue
        queue, seen = [start], {start}
        for code in queue:
            if finish in seen:
                break
            for flip in flips:
                following = code ^ flip
                if following not in seen and table[following] <= height:
                    queue.append(following)
                    seen.add(following)
        if finish in seen:
            hi = mid
        else:
            lo = mid + 1
    return {"lower_bound": lower, "exact": heights[lo] - table[start]}


def benchmark_lattice_svp(basis, m=1, seed=7, p=1):
    """Compare the four classical QUBO solvers and sample QAOA within the simulator limit."""
    if type(p) is not int or not 1 <= p <= 3:
        raise ValueError("p must be an integer in 1..3")
    compiled = compile_lattice_svp(basis, m)
    ising, model = compiled["ising"], compiled["model"]
    lll = lll_reduce(basis)
    lll["in_box"] = all(abs(v) <= m for v in lll["z"])
    table_info = energy_table(ising) if model.n <= MAX_STATEVECTOR_QUBITS else None
    reference = _reference(compiled)
    runs = [dsb(ising, seed=seed, steps=280, n_trajectories=20, backend="pure"),
            bsb(ising, seed=seed, steps=280, n_trajectories=20, backend="pure"),
            simulated_annealing(ising, seed=seed, sweeps=220, restarts=8),
            tabu_search(ising, seed=seed, iterations=40 * model.n, restarts=5)]
    results = [{"solver": run["solver"], "elapsed_ms": run["elapsed_ms"],
                **decode_lattice_svp(compiled, spins_to_bits(run["spins"]))} for run in runs]
    angles = {}
    qaoa = {"status": "circuit-only", "limit": MAX_STATEVECTOR_QUBITS}
    if table_info:
        run = optimize_qaoa(ising, p=p, seed=seed, shots=512, grid_gamma=5, grid_beta=6,
                            max_evals=90, table_info=table_info)
        angles = {"gammas": run["gammas"], "betas": run["betas"]}
        qaoa = {"status": "sampled", "shots": 512, "expectation": run["expectation"], "evaluated": run["evals"]}
        results.append({"solver": "qaoa", "elapsed_ms": run["elapsed_ms"],
                        **decode_lattice_svp(compiled, run["best_sample"]["bits"])})
    keys = ("d", "m", "determinant", "data_bits", "penalty", "norm_squared_upper_bound")
    return {**{k: compiled[k] for k in keys}, "n": model.n, "lll": lll, "reference": reference,
            "results": results, "barrier": _barrier(compiled, reference, table_info and table_info["table"]) if reference else None,
            "qaoa": qaoa, "qasm": qaoa_qasm3(ising, p=p, **angles)}


def lattice_scaling(m=1):
    """Model-size projections, not concrete cryptanalytic resource estimates."""
    _bound(m)
    profiles = [("ML-KEM · polynomial", 256, 3329), ("ML-KEM-512", 512, 3329),
                ("ML-KEM-768", 768, 3329), ("ML-KEM-1024", 1024, 3329),
                ("ML-DSA-65 · signing", 1280, 8380417), ("ML-DSA-65 · public", 1536, 8380417)]
    rows = []
    for profile, d, q in profiles:
        data = 2 * d * len(_weights(m))
        qubits = data + len(_weights(data - 1))
        growing_data = 2 * d * (d + 1)
        rows.append({"profile": profile, "d": d, "q": q, "qubits": qubits, "log10_states": qubits * log10(2),
                     "log10_vectors": d * log10(2 * m + 1), "max_zz_terms": qubits * (qubits - 1) // 2,
                     "log10_energy_scale": 2 * (log10(q) + log10(m)), "q_identity_sign_barrier": 1,
                     "growing_bound_qubits": growing_data + len(_weights(growing_data - 1)),
                     "log10_growing_energy_scale": 2 * (log10(q) + d * log10(2))})
    return rows

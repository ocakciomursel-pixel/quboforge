# SPDX-License-Identifier: Apache-2.0
"""Quantum bridge: OpenQASM 3.0 QAOA circuits, an exact statevector QAOA simulator,
a gate-level OpenQASM 3 subset simulator and Qiskit / PennyLane exporters.

Qubit encoding: measured bit b_i = 1 <=> x_i = 1 <=> s_i = +1, hence s_i = -Z_i and

    H_C = sum_{i<j} (-J_ij) Z_i Z_j + sum_i h_i Z_i + c

QAOA layer l: exp(-i gamma_l H_C) then exp(-i beta_l sum_i X_i), realised as
    cx q[i], q[j]; rz(2 gamma w_ij) q[j]; cx q[i], q[j];   (w_ij = -J_ij)
    rz(2 gamma h_i) q[i];
    rx(2 beta) q[i];
"""

from __future__ import annotations

import math
import re
from decimal import Decimal
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

from .qubo_ising import as_ising, energy_from_fields, local_fields, to_csr
from .rng import make_rng, now

MAX_STATEVECTOR_QUBITS = 14


# ------------------------------------------------------------ Pauli operators


def ising_to_pauli(model: Any) -> Dict[str, Any]:
    ising = as_ising(model)
    n, J, h = ising.n, ising.J, ising.h
    zz: List[Dict[str, Any]] = []
    z: List[Dict[str, Any]] = []
    for i in range(n):
        for j in range(i + 1, n):
            w = -0.5 * (J[i * n + j] + J[j * n + i])
            if w != 0:
                zz.append({"i": i, "j": j, "coeff": w})
        if h[i] != 0:
            z.append({"i": i, "coeff": h[i]})
    return {"num_qubits": n, "zz": zz, "z": z, "offset": ising.offset}


def _fmt(v: float) -> str:
    """Mirror of JS Number(v.toPrecision(12)).toString()."""
    f = float(f"{float(v):.12g}")
    if f == 0:
        return "0"
    a = abs(f)
    if f.is_integer() and a < 1e21:
        return str(int(f))
    if 1e-6 <= a < 1e21:
        return format(Decimal(repr(f)), "f")
    mant, exp = repr(f).split("e")
    if mant.endswith(".0"):
        mant = mant[:-2]
    e = int(exp)
    return f"{mant}e{'-' if e < 0 else '+'}{abs(e)}"


def qaoa_qasm3(
    model: Any,
    p: Optional[int] = None,
    gammas: Optional[Sequence[float]] = None,
    betas: Optional[Sequence[float]] = None,
    measure: bool = True,
    measure_style: str = "arrow",
) -> str:
    """Emit an OpenQASM 3.0 QAOA circuit (parametric when no angles are given)."""
    pauli = ising_to_pauli(model)
    n = pauli["num_qubits"]
    if p is None:
        p = len(gammas) if gammas else 1
    parametric = not gammas or not betas
    if not parametric and (len(gammas) != p or len(betas) != p):
        raise ValueError("qaoa_qasm3: gammas and betas must both have length p")
    lines: List[str] = [
        "OPENQASM 3.0;",
        'include "stdgates.inc";',
        "",
        f"// quboforge QAOA circuit: {n} qubits, p = {p}",
        "// H_C = sum_{i<j} w_ij Z_i Z_j + sum_i h_i Z_i   (bit 1 <=> x_i = 1)",
        f"// {len(pauli['zz'])} ZZ terms, {len(pauli['z'])} Z terms, offset {_fmt(pauli['offset'])}",
    ]
    if parametric:
        for layer in range(1, p + 1):
            lines.append(f"input float[64] gamma_{layer};")
            lines.append(f"input float[64] beta_{layer};")
    lines.append(f"qubit[{n}] q;")
    lines.append(f"bit[{n}] c;")
    lines.append("")
    lines.append("h q;")
    for layer in range(1, p + 1):
        lines.append("")
        lines.append(f"// layer {layer}: cost unitary exp(-i gamma H_C)")

        def angle(coeff: float, layer: int = layer) -> str:
            if parametric:
                return f"{_fmt(2 * coeff)} * gamma_{layer}"
            return _fmt(2 * gammas[layer - 1] * coeff)  # type: ignore[index]

        for term in pauli["zz"]:
            lines.append(f"cx q[{term['i']}], q[{term['j']}];")
            lines.append(f"rz({angle(term['coeff'])}) q[{term['j']}];")
            lines.append(f"cx q[{term['i']}], q[{term['j']}];")
        for term in pauli["z"]:
            lines.append(f"rz({angle(term['coeff'])}) q[{term['i']}];")
        lines.append(f"// layer {layer}: mixer unitary exp(-i beta sum X)")
        if parametric:
            lines.append(f"rx(2 * beta_{layer}) q;")
        else:
            lines.append(f"rx({_fmt(2 * betas[layer - 1])}) q;")  # type: ignore[index]
    if measure:
        lines.append("")
        lines.append("c = measure q;" if measure_style == "assign" else "measure q -> c;")
    return "\n".join(lines) + "\n"


# ----------------------------------------------------- energy table (diagonal)


def energy_table(model: Any) -> Dict[str, Any]:
    """Energies of all 2^n computational basis states (index bit i = b_i)."""
    ising = as_ising(model)
    csr = to_csr(ising)
    n = csr.n
    adj = csr.adj
    if n > MAX_STATEVECTOR_QUBITS:
        raise ValueError(f"statevector simulation is limited to {MAX_STATEVECTOR_QUBITS} qubits (got {n})")
    dim = 1 << n
    table = [0.0] * dim
    s = [-1] * n
    g = [0.0] * n
    local_fields(csr, s, g)
    e = energy_from_fields(csr, s, g)
    table[0] = e
    code = 0
    lo = e
    hi = e
    argmin = 0
    for k in range(1, dim):
        i = (k & -k).bit_length() - 1
        d_e = 2.0 * s[i] * g[i]
        delta = -2 * s[i]
        s[i] = -s[i]
        for j, v in adj[i]:
            g[j] += v * delta
        e += d_e
        code ^= 1 << i
        table[code] = e
        if e < lo:
            lo = e
            argmin = code
        if e > hi:
            hi = e
    # Remove Gray-walk drift on the extremal value.
    s = [1 if (argmin >> i) & 1 else -1 for i in range(n)]
    local_fields(csr, s, g)
    lo = energy_from_fields(csr, s, g)
    table[argmin] = lo
    return {"n": n, "dim": dim, "table": table, "min": lo, "max": hi, "argmin": argmin}


# ------------------------------------------------------- statevector QAOA core


def _apply_rx_all(amp: List[complex], n: int, beta: float) -> None:
    c = math.cos(beta)
    isn = -1j * math.sin(beta)
    dim = len(amp)
    for q in range(n):
        bit = 1 << q
        for base in range(0, dim, bit << 1):
            for i0 in range(base, base + bit):
                i1 = i0 + bit
                a0 = amp[i0]
                a1 = amp[i1]
                amp[i0] = c * a0 + isn * a1
                amp[i1] = isn * a0 + c * a1


def qaoa_statevector(info: Mapping[str, Any], gammas: Sequence[float], betas: Sequence[float]) -> List[complex]:
    """|psi(gamma, beta)> = prod_l exp(-i beta_l B) exp(-i gamma_l H_C) |+>^n."""
    n = info["n"]
    dim = info["dim"]
    table = info["table"]
    amp: List[complex] = [complex(1.0 / math.sqrt(dim), 0.0)] * dim
    for layer in range(len(gammas)):
        gamma = gammas[layer]
        for zidx in range(dim):
            theta = -gamma * table[zidx]
            amp[zidx] = amp[zidx] * complex(math.cos(theta), math.sin(theta))
        _apply_rx_all(amp, n, betas[layer])
    return amp


def probabilities(state: Sequence[complex]) -> List[float]:
    return [a.real * a.real + a.imag * a.imag for a in state]


def qaoa_expectation(info: Mapping[str, Any], gammas: Sequence[float], betas: Sequence[float]) -> float:
    amp = qaoa_statevector(info, gammas, betas)
    table = info["table"]
    e = 0.0
    for zidx in range(len(amp)):
        a = amp[zidx]
        e += (a.real * a.real + a.imag * a.imag) * table[zidx]
    return e


def _code_to_bits(code: int, n: int) -> List[int]:
    return [(code >> i) & 1 for i in range(n)]


def optimize_qaoa(
    model: Any,
    p: int = 1,
    seed: int = 1,
    max_evals: int = 4000,
    shots: int = 1024,
    grid_gamma: int = 40,
    grid_beta: int = 24,
    table_info: Optional[Mapping[str, Any]] = None,
) -> Dict[str, Any]:
    """Optimise the 2p QAOA angles on the exact statevector.

    p = 1 starts from a coarse grid; p > 1 from the INTERP extension of the
    (p - 1) optimum. Refinement is coordinate descent with step halving.
    """
    ising = as_ising(model)
    t0 = now()
    info = table_info if table_info is not None else energy_table(ising)
    csr = to_csr(ising)
    n = info["n"]
    dim = info["dim"]
    table = info["table"]
    scale = 0.0
    for i in range(n):
        sq = csr.h[i] * csr.h[i]
        for _, v in csr.adj[i]:
            sq += v * v
        scale += sq
    scale = math.sqrt(scale / max(1, n)) or 1.0
    gamma_max = math.pi / (2.0 * scale)
    evals = 0

    def f(params: Sequence[float], layers: int) -> float:
        nonlocal evals
        evals += 1
        return qaoa_expectation(info, params[:layers], params[layers:])

    best: Optional[Dict[str, Any]] = None
    trace: List[Dict[str, Any]] = []
    for depth in range(1, p + 1):
        params: List[float]
        if depth == 1:
            best_val = math.inf
            params = [0.0, 0.0]
            for a in range(1, grid_gamma + 1):
                for b in range(grid_beta):
                    cand = [gamma_max * a / grid_gamma, -math.pi / 4 + (math.pi / 2) * ((b + 0.5) / grid_beta)]
                    val = f(cand, 1)
                    if val < best_val:
                        best_val = val
                        params = cand
        else:
            # INTERP: linear interpolation of the previous schedule (Zhou et al. 2020).
            assert best is not None
            prev = best["params"]
            q = depth - 1
            gs: List[float] = []
            bs: List[float] = []
            for i in range(1, depth + 1):
                lo = i - 2 if i - 2 >= 0 else None
                hi = i - 1 if i - 1 < q else None
                gl = 0.0 if lo is None else prev[lo]
                gh = 0.0 if hi is None else prev[hi]
                bl = 0.0 if lo is None else prev[q + lo]
                bh = 0.0 if hi is None else prev[q + hi]
                gs.append(((i - 1) / q) * gl + ((q - i + 1) / q) * gh)
                bs.append(((i - 1) / q) * bl + ((q - i + 1) / q) * bh)
            params = gs + bs
        value = f(params, depth)
        step_g = gamma_max / 16
        step_b = math.pi / 32
        budget = max_evals // p
        start = evals
        while step_b > 1e-5 and evals - start < budget:
            improved = False
            for k in range(2 * depth):
                step = step_g if k < depth else step_b
                for direction in (1, -1):
                    cand = list(params)
                    cand[k] += direction * step
                    val = f(cand, depth)
                    if val < value - 1e-12:
                        value = val
                        params = cand
                        improved = True
                        break
            if not improved:
                step_g *= 0.5
                step_b *= 0.5
        if best is not None and best["value"] < value:
            # Never report a deeper circuit that is worse than padding the shallower one.
            q = depth - 1
            params = list(best["params"][:q]) + [0.0] + list(best["params"][q:]) + [0.0]
            value = best["value"]
        best = {"params": params, "value": value}
        trace.append({"p": depth, "expectation": value})

    assert best is not None
    gammas = list(best["params"][:p])
    betas = list(best["params"][p:])
    probs = probabilities(qaoa_statevector(info, gammas, betas))
    expectation = 0.0
    p_optimal = 0.0
    most_probable = 0
    tol = 1e-9 * max(1.0, abs(info["min"]))
    for zidx in range(dim):
        expectation += probs[zidx] * table[zidx]
        if table[zidx] <= info["min"] + tol:
            p_optimal += probs[zidx]
        if probs[zidx] > probs[most_probable]:
            most_probable = zidx
    # Finite-shot sampling, exactly what a QPU run would return.
    rng = make_rng(seed)
    cdf = [0.0] * dim
    acc = 0.0
    for zidx in range(dim):
        acc += probs[zidx]
        cdf[zidx] = acc
    best_sample = -1
    for _ in range(shots):
        u = rng.next() * acc
        lo_i = 0
        hi_i = dim - 1
        while lo_i < hi_i:
            mid = (lo_i + hi_i) >> 1
            if cdf[mid] < u:
                lo_i = mid + 1
            else:
                hi_i = mid
        if best_sample < 0 or table[lo_i] < table[best_sample]:
            best_sample = lo_i
    if best_sample < 0:
        best_sample = most_probable
    span = info["max"] - info["min"]
    return {
        "solver": "qaoa",
        "p": p,
        "num_qubits": n,
        "gammas": gammas,
        "betas": betas,
        "expectation": expectation,
        "ground_energy": info["min"],
        "max_energy": info["max"],
        "approx_ratio": (info["max"] - expectation) / span if span > 0 else 1.0,
        "p_optimal": p_optimal,
        "ground_bits": _code_to_bits(info["argmin"], n),
        "most_probable": {
            "bits": _code_to_bits(most_probable, n),
            "energy": table[most_probable],
            "probability": probs[most_probable],
        },
        "best_sample": {"bits": _code_to_bits(best_sample, n), "energy": table[best_sample], "shots": shots},
        "probs": probs,
        "trace": trace,
        "evals": evals,
        "qasm": qaoa_qasm3(ising, p=p, gammas=gammas, betas=betas),
        "elapsed_ms": now() - t0,
    }


# --------------------------------------------- OpenQASM 3 subset: parse/verify

GATES: Dict[str, Dict[str, int]] = {
    "h": {"qubits": 1, "params": 0},
    "x": {"qubits": 1, "params": 0},
    "y": {"qubits": 1, "params": 0},
    "z": {"qubits": 1, "params": 0},
    "s": {"qubits": 1, "params": 0},
    "sdg": {"qubits": 1, "params": 0},
    "rx": {"qubits": 1, "params": 1},
    "ry": {"qubits": 1, "params": 1},
    "rz": {"qubits": 1, "params": 1},
    "p": {"qubits": 1, "params": 1},
    "cx": {"qubits": 2, "params": 0},
    "cz": {"qubits": 2, "params": 0},
}

_TOKEN_RE = re.compile(
    r"\d+\.?\d*(?:[eE][-+]?\d+)?|\.\d+(?:[eE][-+]?\d+)?|[A-Za-z_π][A-Za-z_0-9]*|[-+*/()]"
)
_IDENT = r"[A-Za-z_][A-Za-z_0-9]*"


def _eval_expression(text: str, env: Mapping[str, float]) -> float:
    tokens = _TOKEN_RE.findall(text)
    if "".join(tokens) != re.sub(r"\s+", "", text):
        raise ValueError(f'cannot parse expression "{text}"')
    pos = 0

    def peek() -> Optional[str]:
        return tokens[pos] if pos < len(tokens) else None

    def take() -> Optional[str]:
        nonlocal pos
        tok = tokens[pos] if pos < len(tokens) else None
        pos += 1
        return tok

    def primary() -> float:
        t = take()
        if t is None:
            raise ValueError(f'unexpected end of expression "{text}"')
        if t == "(":
            v = total()
            if take() != ")":
                raise ValueError(f'missing ")" in "{text}"')
            return v
        if t == "-":
            return -primary()
        if t == "+":
            return primary()
        if t[0].isdigit() or t[0] == ".":
            return float(t)
        if t in ("pi", "π"):
            return math.pi
        if t == "tau":
            return 2.0 * math.pi
        if t == "euler":
            return math.e
        if t in env:
            return float(env[t])
        raise ValueError(f'undefined identifier "{t}"')

    def product() -> float:
        v = primary()
        while peek() in ("*", "/"):
            op = take()
            r = primary()
            if op == "*":
                v = v * r
            else:
                if r == 0:
                    raise ValueError(f'expression "{text}" is not finite')
                v = v / r
        return v

    def total() -> float:
        v = product()
        while peek() in ("+", "-"):
            op = take()
            r = product()
            v = v + r if op == "+" else v - r
        return v

    value = total()
    if pos != len(tokens):
        raise ValueError(f'trailing tokens in "{text}"')
    if not math.isfinite(value):
        raise ValueError(f'expression "{text}" is not finite')
    return value


def _split_top_level(text: str) -> List[str]:
    parts: List[str] = []
    depth = 0
    cur = ""
    for ch in text:
        if ch in "([":
            depth += 1
        if ch in ")]":
            depth -= 1
        if ch == "," and depth == 0:
            parts.append(cur.strip())
            cur = ""
        else:
            cur += ch
    if cur.strip():
        parts.append(cur.strip())
    return parts


def parse_qasm3(text: str, inputs: Optional[Mapping[str, float]] = None) -> Dict[str, Any]:
    """Parse the OpenQASM 3 subset emitted by quboforge. Never raises on malformed input.

    Returns {"ok", "errors", "program"}.
    """
    errors: List[str] = []
    program: Dict[str, Any] = {
        "version": None, "qregs": {}, "cregs": {}, "num_qubits": 0, "num_bits": 0,
        "inputs": [], "ops": [], "measures": [],
    }
    clean = re.sub(r"/\*[\s\S]*?\*/", " ", text)
    clean = re.sub(r"//[^\n]*", " ", clean)
    if clean.strip() and not re.search(r";\s*$", clean):
        errors.append('last statement is not terminated by ";"')
    statements = [s.strip() for s in clean.split(";")]
    statements = [s for s in statements if s]
    env: Dict[str, float] = dict(inputs or {})

    def resolve(operand: str, regs: Mapping[str, Dict[str, int]], label: str) -> List[int]:
        m = re.fullmatch(rf"({_IDENT})(?:\[(\d+)\])?", operand)
        if not m:
            raise ValueError(f'bad {label} operand "{operand}"')
        reg = regs.get(m.group(1))
        if reg is None:
            raise ValueError(f'undeclared {label} register "{m.group(1)}"')
        if m.group(2) is None:
            return [reg["offset"] + k for k in range(reg["size"])]
        idx = int(m.group(2))
        if idx >= reg["size"]:
            raise ValueError(f'index {idx} out of range for "{m.group(1)}[{reg["size"]}]"')
        return [reg["offset"] + idx]

    def handle(stmt: str, index: int) -> None:
        if index == 0:
            m = re.fullmatch(r"OPENQASM\s+(\d+(?:\.\d+)?)", stmt)
            if not m:
                raise ValueError('first statement must be "OPENQASM 3.0;"')
            version = float(m.group(1))
            if version < 3 or version >= 4:
                raise ValueError(f"unsupported OpenQASM version {m.group(1)}")
            program["version"] = m.group(1)
            return
        if re.fullmatch(r'include\s+"[^"]+"', stmt):
            return
        m = re.fullmatch(rf"input\s+(?:float(?:\[\d+\])?|angle(?:\[\d+\])?)\s+({_IDENT})", stmt)
        if m:
            program["inputs"].append(m.group(1))
            env.setdefault(m.group(1), 0.0)
            return
        m = re.fullmatch(rf"qubit(?:\[(\d+)\])?\s+({_IDENT})", stmt)
        if m:
            size = 1 if m.group(1) is None else int(m.group(1))
            if size < 1:
                raise ValueError("qubit register must have positive size")
            if m.group(2) in program["qregs"] or m.group(2) in program["cregs"]:
                raise ValueError(f'redeclaration of "{m.group(2)}"')
            program["qregs"][m.group(2)] = {"offset": program["num_qubits"], "size": size}
            program["num_qubits"] += size
            return
        m = re.fullmatch(rf"bit(?:\[(\d+)\])?\s+({_IDENT})", stmt)
        if m:
            size = 1 if m.group(1) is None else int(m.group(1))
            if m.group(2) in program["qregs"] or m.group(2) in program["cregs"]:
                raise ValueError(f'redeclaration of "{m.group(2)}"')
            program["cregs"][m.group(2)] = {"offset": program["num_bits"], "size": size}
            program["num_bits"] += size
            return
        if re.match(r"barrier\b", stmt):
            return
        measure: Optional[Tuple[str, str]] = None
        m = re.fullmatch(r"measure\s+(\S+)\s*->\s*(\S+)", stmt)
        if m:
            measure = (m.group(1), m.group(2))
        else:
            m = re.fullmatch(r"(\S+)\s*=\s*measure\s+(\S+)", stmt)
            if m:
                measure = (m.group(2), m.group(1))
        if measure:
            qs = resolve(measure[0], program["qregs"], "qubit")
            cs = resolve(measure[1], program["cregs"], "bit")
            if len(qs) != len(cs):
                raise ValueError("measure: qubit and bit operands differ in size")
            for k, qb in enumerate(qs):
                program["measures"].append({"qubit": qb, "bit": cs[k]})
            return
        m = re.fullmatch(rf"({_IDENT})\s*(?:\(([\s\S]*)\))?\s+([\s\S]+)", stmt)
        if not m:
            raise ValueError(f'unrecognised statement "{stmt}"')
        name = m.group(1)
        spec = GATES.get(name)
        if spec is None:
            raise ValueError(f'unknown gate "{name}"')
        params = [] if m.group(2) is None else [_eval_expression(e, env) for e in _split_top_level(m.group(2))]
        if len(params) != spec["params"]:
            raise ValueError(f'gate "{name}" expects {spec["params"]} parameter(s)')
        operands = [resolve(o, program["qregs"], "qubit") for o in _split_top_level(m.group(3))]
        if len(operands) != spec["qubits"]:
            raise ValueError(f'gate "{name}" expects {spec["qubits"]} qubit operand(s)')
        if program["measures"]:
            raise ValueError("gate after measurement is not supported by this subset")
        width = max(len(o) for o in operands)
        for o in operands:
            if len(o) != 1 and len(o) != width:
                raise ValueError("broadcast operands differ in size")
        for k in range(width):
            qubits = [o[0] if len(o) == 1 else o[k] for o in operands]
            if len(set(qubits)) != len(qubits):
                raise ValueError(f'gate "{name}" applied twice to the same qubit')
            program["ops"].append({"gate": name, "params": params, "qubits": qubits})

    for index, stmt in enumerate(statements):
        try:
            handle(stmt, index)
        except Exception as err:  # noqa: BLE001 - the parser must never raise
            errors.append(f"statement {index + 1}: {err}")
    if not program["version"]:
        errors.append("missing OPENQASM version header")
    if program["num_qubits"] == 0:
        errors.append("no qubit register declared")
    return {"ok": len(errors) == 0, "errors": errors, "program": program}


def validate_qasm3(text: str) -> Dict[str, Any]:
    parsed = parse_qasm3(text)
    program = parsed["program"]
    counts: Dict[str, int] = {}
    depth_at = [0] * max(1, program["num_qubits"])
    for op in program["ops"]:
        counts[op["gate"]] = counts.get(op["gate"], 0) + 1
        d = 0
        for q in op["qubits"]:
            d = max(d, depth_at[q])
        for q in op["qubits"]:
            depth_at[q] = d + 1
    return {
        "ok": parsed["ok"],
        "errors": parsed["errors"],
        "stats": {
            "version": program["version"],
            "qubits": program["num_qubits"],
            "bits": program["num_bits"],
            "gates": len(program["ops"]),
            "two_qubit_gates": counts.get("cx", 0) + counts.get("cz", 0),
            "depth": max(depth_at),
            "measurements": len(program["measures"]),
            "inputs": program["inputs"],
            "counts": counts,
        },
    }


def _gate_matrix(gate: str, params: Sequence[float]) -> Tuple[complex, complex, complex, complex]:
    """Return (a, b, c, d) for the 2x2 matrix [[a, b], [c, d]]."""
    t = params[0] if params else 0.0
    c = math.cos(t / 2)
    s = math.sin(t / 2)
    r = math.sqrt(0.5)
    if gate == "h":
        return (r, r, r, -r)
    if gate == "x":
        return (0, 1, 1, 0)
    if gate == "y":
        return (0, -1j, 1j, 0)
    if gate == "z":
        return (1, 0, 0, -1)
    if gate == "s":
        return (1, 0, 0, 1j)
    if gate == "sdg":
        return (1, 0, 0, -1j)
    if gate == "rx":
        return (c, -1j * s, -1j * s, c)
    if gate == "ry":
        return (c, -s, s, c)
    if gate == "rz":
        return (complex(c, -s), 0, 0, complex(c, s))
    if gate == "p":
        return (1, 0, 0, complex(math.cos(t), math.sin(t)))
    raise ValueError(f"no matrix for gate {gate}")


def simulate_qasm3(text: str, inputs: Optional[Mapping[str, float]] = None) -> Dict[str, Any]:
    """Execute an OpenQASM 3 subset program gate by gate on a statevector.

    Independent from the diagonal QAOA simulator, so agreement validates both.
    """
    parsed = parse_qasm3(text, inputs)
    if not parsed["ok"]:
        raise ValueError("invalid OpenQASM 3 program: " + "; ".join(parsed["errors"]))
    program = parsed["program"]
    n = program["num_qubits"]
    if n > MAX_STATEVECTOR_QUBITS + 2:
        raise ValueError("simulate_qasm3: too many qubits")
    dim = 1 << n
    amp: List[complex] = [0j] * dim
    amp[0] = 1 + 0j
    for op in program["ops"]:
        gate = op["gate"]
        if gate in ("cx", "cz"):
            cb = 1 << op["qubits"][0]
            tb = 1 << op["qubits"][1]
            for zidx in range(dim):
                if not (zidx & cb) or (zidx & tb):
                    continue
                partner = zidx | tb
                if gate == "cx":
                    amp[zidx], amp[partner] = amp[partner], amp[zidx]
                else:
                    amp[partner] = -amp[partner]
        else:
            a, b, c, d = _gate_matrix(gate, op["params"])
            bit = 1 << op["qubits"][0]
            for base in range(0, dim, bit << 1):
                for i0 in range(base, base + bit):
                    i1 = i0 + bit
                    v0 = amp[i0]
                    v1 = amp[i1]
                    amp[i0] = a * v0 + b * v1
                    amp[i1] = c * v0 + d * v1
    return {"num_qubits": n, "state": amp, "probs": probabilities(amp), "program": program}


# ------------------------------------------------------------------- exporters


def to_qiskit(model: Any) -> Dict[str, Any]:
    """Qiskit: list for SparsePauliOp.from_list (labels are little-endian)."""
    pauli = ising_to_pauli(model)
    n = pauli["num_qubits"]

    def label(qubits: Sequence[int]) -> str:
        chars = ["I"] * n
        for q in qubits:
            chars[n - 1 - q] = "Z"
        return "".join(chars)

    paulis: List[Tuple[str, float]] = []
    for t in pauli["zz"]:
        paulis.append((label([t["i"], t["j"]]), t["coeff"]))
    for t in pauli["z"]:
        paulis.append((label([t["i"]]), t["coeff"]))
    if pauli["offset"] != 0:
        paulis.append((label([]), pauli["offset"]))
    sparse_list: List[Tuple[str, List[int], float]] = [("ZZ", [t["i"], t["j"]], t["coeff"]) for t in pauli["zz"]]
    sparse_list += [("Z", [t["i"]], t["coeff"]) for t in pauli["z"]]
    python = "\n".join(
        [
            "from qiskit.quantum_info import SparsePauliOp",
            "",
            "hamiltonian = SparsePauliOp.from_list([",
            *[f'    ("{l}", {_fmt(c)}),' for l, c in paulis],
            "])",
            "",
        ]
    )
    return {"num_qubits": n, "paulis": paulis, "sparse_list": sparse_list, "offset": pauli["offset"], "python": python}


def to_sparse_pauli_op(model: Any) -> Any:
    """Build a real qiskit SparsePauliOp (requires the optional `qiskit` extra)."""
    from qiskit.quantum_info import SparsePauliOp  # type: ignore[import-not-found]

    return SparsePauliOp.from_list(to_qiskit(model)["paulis"])


def to_pennylane(model: Any) -> Dict[str, Any]:
    """PennyLane: coefficients + PauliZ observables for qml.Hamiltonian."""
    pauli = ising_to_pauli(model)
    terms: List[Dict[str, Any]] = [
        {"coeff": t["coeff"], "ops": [("Z", t["i"]), ("Z", t["j"])]} for t in pauli["zz"]
    ]
    terms += [{"coeff": t["coeff"], "ops": [("Z", t["i"])]} for t in pauli["z"]]
    python = "\n".join(
        [
            "import pennylane as qml",
            "",
            f"coeffs = [{', '.join(_fmt(t['coeff']) for t in terms)}]",
            "observables = [",
            *["    " + " @ ".join(f"qml.PauliZ({w})" for _, w in t["ops"]) + "," for t in terms],
            "]",
            "hamiltonian = qml.Hamiltonian(coeffs, observables)",
            f"offset = {_fmt(pauli['offset'])}",
            "",
        ]
    )
    return {"num_qubits": pauli["num_qubits"], "terms": terms, "offset": pauli["offset"], "python": python}


def to_pennylane_hamiltonian(model: Any) -> Any:
    """Build a real qml.Hamiltonian (requires the optional `pennylane` extra)."""
    import pennylane as qml  # type: ignore[import-not-found]

    exported = to_pennylane(model)
    coeffs = [t["coeff"] for t in exported["terms"]]
    observables = []
    for t in exported["terms"]:
        obs = qml.PauliZ(t["ops"][0][1])
        for _, wire in t["ops"][1:]:
            obs = obs @ qml.PauliZ(wire)
        observables.append(obs)
    return qml.Hamiltonian(coeffs, observables)


__all__ = (
    "MAX_STATEVECTOR_QUBITS", "GATES", "ising_to_pauli", "qaoa_qasm3", "energy_table",
    "qaoa_statevector", "probabilities", "qaoa_expectation", "optimize_qaoa",
    "parse_qasm3", "validate_qasm3", "simulate_qasm3", "to_qiskit", "to_sparse_pauli_op",
    "to_pennylane", "to_pennylane_hamiltonian",
)

# SPDX-License-Identifier: Apache-2.0
"""QUBO <-> Ising conversion, energy evaluation and file formats.

Conventions (identical to the JavaScript core):
    QUBO  : E(x) = x^T Q x + offset,                x_i in {0, 1}
    Ising : E(s) = -1/2 s^T J s - h^T s + offset,   s_i in {-1, +1}
    Link  : x_i = (1 + s_i) / 2
J is symmetric with a zero diagonal. Matrices are stored dense, row-major, in
flat Python lists.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence, Tuple, Union

from .rng import make_rng

Edge = Tuple[int, int, float]


@dataclass
class Qubo:
    n: int
    Q: List[float]
    offset: float = 0.0
    kind: str = "qubo"


@dataclass
class Ising:
    n: int
    J: List[float]
    h: List[float]
    offset: float = 0.0
    kind: str = "ising"


@dataclass
class Graph:
    n: int
    edges: List[Edge] = field(default_factory=list)


@dataclass
class Csr:
    """Compressed-row view of the couplings shared by every solver."""

    n: int
    row_ptr: List[int]
    col: List[int]
    val: List[float]
    adj: List[List[Tuple[int, float]]]
    h: List[float]
    offset: float
    nnz: int
    sum_sq: float


Model = Union[Qubo, Ising]


# ---------------------------------------------------------------- containers


def create_qubo(n: int, offset: float = 0.0) -> Qubo:
    return Qubo(n=n, Q=[0.0] * (n * n), offset=offset)


def create_ising(n: int, offset: float = 0.0) -> Ising:
    return Ising(n=n, J=[0.0] * (n * n), h=[0.0] * n, offset=offset)


def qubo_from_matrix(rows: Sequence[Sequence[float]], offset: float = 0.0) -> Qubo:
    n = len(rows)
    qubo = create_qubo(n, offset)
    for i in range(n):
        if len(rows[i]) != n:
            raise ValueError("qubo_from_matrix: matrix must be square")
        for j in range(n):
            qubo.Q[i * n + j] = float(rows[i][j])
    return qubo


def _normalise_entries(entries: Any) -> List[Edge]:
    out: List[Edge] = []
    if isinstance(entries, Mapping):
        for key, w in entries.items():
            if isinstance(key, str):
                parts = re.sub(r"[()\s]", "", key).split(",")
                if len(parts) != 2:
                    raise ValueError(f"bad QUBO dictionary key: {key}")
                i, j = int(parts[0]), int(parts[1])
            else:
                i, j = int(key[0]), int(key[1])
            out.append((i, j, float(w)))
    else:
        for e in entries:
            out.append((int(e[0]), int(e[1]), float(e[2])))
    for i, j, w in out:
        if i < 0 or j < 0 or not math.isfinite(w):
            raise ValueError(f"bad QUBO entry: ({i}, {j}) -> {w}")
    return out


def qubo_from_dict(entries: Any, n: Optional[int] = None, offset: float = 0.0) -> Qubo:
    """Build a QUBO from {(i, j): w} (or "i,j" keys, or [i, j, w] rows); repeated keys accumulate."""
    items = _normalise_entries(entries)
    size = n
    if size is None:
        size = 0
        for i, j, _ in items:
            size = max(size, i + 1, j + 1)
    qubo = create_qubo(size, offset)
    for i, j, w in items:
        if i >= size or j >= size:
            raise ValueError("qubo_from_dict: index out of range")
        qubo.Q[i * size + j] += w
    return qubo


def qubo_to_dict(qubo: Qubo) -> Dict[Tuple[int, int], float]:
    """Upper-triangular dictionary {(i, j): w} with i <= j (w = Q_ij + Q_ji for i < j)."""
    n, Q = qubo.n, qubo.Q
    out: Dict[Tuple[int, int], float] = {}
    for i in range(n):
        for j in range(i, n):
            w = Q[i * n + i] if i == j else Q[i * n + j] + Q[j * n + i]
            if w != 0:
                out[(i, j)] = w
    return out


# ------------------------------------------------------------------ energies


def qubo_energy(qubo: Qubo, x: Sequence[int]) -> float:
    n, Q = qubo.n, qubo.Q
    on = [j for j in range(n) if x[j]]
    e = qubo.offset
    for i in on:
        row = i * n
        acc = 0.0
        for j in on:
            acc += Q[row + j]
        e += acc
    return e


def ising_energy(ising: Ising, s: Sequence[int]) -> float:
    n, J, h = ising.n, ising.J, ising.h
    e = ising.offset
    for i in range(n):
        row = i * n
        acc = 0.0
        for j in range(n):
            acc += J[row + j] * s[j]
        e -= s[i] * (0.5 * acc + h[i])
    return e


def spins_to_bits(s: Sequence[int]) -> List[int]:
    return [1 if v > 0 else 0 for v in s]


def bits_to_spins(x: Sequence[int]) -> List[int]:
    return [1 if v else -1 for v in x]


# --------------------------------------------------------------- conversions


def qubo_to_ising(qubo: Qubo) -> Ising:
    """QUBO -> Ising with S = (Q + Q^T) / 2:

    J_ij = -S_ij / 2 (i != j), h_i = -1/2 sum_j S_ij,
    offset = c + 1/4 sum_ij S_ij + 1/4 sum_i S_ii.
    """
    n, Q = qubo.n, qubo.Q
    ising = create_ising(n, qubo.offset)
    total = 0.0
    trace = 0.0
    for i in range(n):
        row_sum = 0.0
        for j in range(n):
            sij = 0.5 * (Q[i * n + j] + Q[j * n + i])
            row_sum += sij
            if i != j:
                ising.J[i * n + j] = -0.5 * sij
        ising.h[i] = -0.5 * row_sum
        total += row_sum
        trace += Q[i * n + i]
    ising.offset += 0.25 * total + 0.25 * trace
    return ising


def ising_to_qubo(ising: Ising) -> Qubo:
    """Ising -> symmetric QUBO:

    Q_ij = -2 J_ij (i != j), Q_ii = 2 sum_j J_ij - 2 h_i,
    offset = c - 1/2 sum_ij J_ij + sum_i h_i.
    """
    n, J, h = ising.n, ising.J, ising.h
    qubo = create_qubo(n, ising.offset)
    sum_j = 0.0
    sum_h = 0.0
    for i in range(n):
        row_sum = 0.0
        for j in range(n):
            if i == j:
                continue
            jij = 0.5 * (J[i * n + j] + J[j * n + i])
            row_sum += jij
            qubo.Q[i * n + j] = -2.0 * jij
        qubo.Q[i * n + i] = 2.0 * row_sum - 2.0 * h[i]
        sum_j += row_sum
        sum_h += h[i]
    qubo.offset += -0.5 * sum_j + sum_h
    return qubo


def as_ising(model: Any) -> Ising:
    """Accept either model and return the Ising form."""
    if isinstance(model, Ising):
        return model
    if isinstance(model, Qubo):
        return qubo_to_ising(model)
    raise TypeError("as_ising: expected a Qubo or Ising model")


def verify_equivalence(qubo: Qubo, samples: int = 64, seed: int = 7) -> Dict[str, float]:
    """Largest |E_qubo(x) - E_ising(s)| and round-trip error over random assignments."""
    ising = qubo_to_ising(qubo)
    back = ising_to_qubo(ising)
    rng = make_rng(seed)
    n = qubo.n
    max_diff = 0.0
    max_round_trip = 0.0
    scale = 0.0
    for _ in range(samples):
        x = [0 if rng.next() < 0.5 else 1 for _ in range(n)]
        eq = qubo_energy(qubo, x)
        ei = ising_energy(ising, bits_to_spins(x))
        eb = qubo_energy(back, x)
        max_diff = max(max_diff, abs(eq - ei))
        max_round_trip = max(max_round_trip, abs(eq - eb))
        scale = max(scale, abs(eq))
    return {"max_diff": max_diff, "max_round_trip": max_round_trip, "scale": scale, "samples": samples}


# ---------------------------------------------------------- sparse (CSR) view


def to_csr(ising: Ising) -> Csr:
    n, J = ising.n, ising.J
    row_ptr = [0] * (n + 1)
    col: List[int] = []
    val: List[float] = []
    adj: List[List[Tuple[int, float]]] = []
    sum_sq = 0.0
    for i in range(n):
        row_ptr[i] = len(col)
        row = i * n
        neighbours: List[Tuple[int, float]] = []
        for j in range(n):
            v = J[row + j]
            if v != 0 and i != j:
                col.append(j)
                val.append(v)
                neighbours.append((j, v))
                sum_sq += v * v
        adj.append(neighbours)
    row_ptr[n] = len(col)
    return Csr(n=n, row_ptr=row_ptr, col=col, val=val, adj=adj, h=ising.h, offset=ising.offset, nnz=len(col), sum_sq=sum_sq)


def local_fields(csr: Csr, s: Sequence[float], out: Optional[List[float]] = None) -> List[float]:
    """g_i = sum_j J_ij s_j + h_i (minus the energy gradient)."""
    n = csr.n
    if out is None:
        out = [0.0] * n
    h = csr.h
    adj = csr.adj
    for i in range(n):
        acc = h[i]
        for j, v in adj[i]:
            acc += v * s[j]
        out[i] = acc
    return out


def energy_from_fields(csr: Csr, s: Sequence[float], g: Sequence[float]) -> float:
    e = 0.0
    h = csr.h
    for i in range(csr.n):
        e -= 0.5 * s[i] * (g[i] + h[i])
    return e + csr.offset


# --------------------------------------------------------------------- graphs


def parse_dimacs(text: str) -> Graph:
    """Parse DIMACS ("p edge N M" / "e i j [w]") or Gset ("N M" then "i j w"), 1-based."""
    n = 0
    edges: List[Edge] = []
    header_seen = False
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line[0] in ("c", "%", "#"):
            continue
        tok = line.split()
        if tok[0] == "p":
            n = int(tok[2])
            header_seen = True
        elif tok[0] in ("e", "a"):
            edges.append((int(tok[1]) - 1, int(tok[2]) - 1, float(tok[3]) if len(tok) > 3 else 1.0))
        elif not header_seen:
            n = int(tok[0])
            header_seen = True
        else:
            edges.append((int(tok[0]) - 1, int(tok[1]) - 1, float(tok[2]) if len(tok) > 2 else 1.0))
    for i, j, w in edges:
        if not (0 <= i < n and 0 <= j < n) or not math.isfinite(w):
            raise ValueError("parse_dimacs: edge out of range or malformed")
    return Graph(n=n, edges=edges)


def _num(v: float) -> str:
    """Compact number formatting: integers without a trailing '.0'."""
    f = float(v)
    if f.is_integer() and abs(f) < 1e16:
        return str(int(f))
    return repr(f)


def to_dimacs(graph: Graph, comment: str = "generated by quboforge") -> str:
    lines = [f"c {comment}", f"p edge {graph.n} {len(graph.edges)}"]
    for i, j, w in graph.edges:
        lines.append(f"e {i + 1} {j + 1} {_num(w)}")
    return "\n".join(lines) + "\n"


def max_cut_to_ising(graph: Graph) -> Ising:
    """Max-Cut as an Ising model whose energy equals minus the cut weight."""
    n = graph.n
    ising = create_ising(n, 0.0)
    total = 0.0
    for i, j, w in graph.edges:
        if i == j:
            continue
        ising.J[i * n + j] -= 0.5 * w
        ising.J[j * n + i] -= 0.5 * w
        total += w
    ising.offset = -0.5 * total
    return ising


def cut_value(graph: Graph, s: Sequence[int]) -> float:
    cut = 0.0
    for i, j, w in graph.edges:
        if s[i] != s[j]:
            cut += w
    return cut


def random_graph(n: int, density: float = 0.5, seed: int = 1, weights: str = "unit") -> Graph:
    """Seeded Erdos-Renyi graph G(n, p) with unit or +-1 weights."""
    rng = make_rng(seed)
    edges: List[Edge] = []
    for i in range(n):
        for j in range(i + 1, n):
            if rng.next() < density:
                if weights == "pm1":
                    edges.append((i, j, -1.0 if rng.next() < 0.5 else 1.0))
                else:
                    edges.append((i, j, 1.0))
    return Graph(n=n, edges=edges)


def random_regular_graph(n: int, d: int = 3, seed: int = 1) -> Graph:
    """Seeded random d-regular graph (pairing model with rejection)."""
    if (n * d) % 2 != 0:
        raise ValueError("random_regular_graph: n * d must be even")
    rng = make_rng(seed)
    for _ in range(2000):
        stubs: List[int] = []
        for i in range(n):
            for _k in range(d):
                stubs.append(i)
        rng.shuffle(stubs)
        seen = set()
        edges: List[Edge] = []
        ok = True
        for k in range(0, len(stubs), 2):
            a = min(stubs[k], stubs[k + 1])
            b = max(stubs[k], stubs[k + 1])
            key = a * n + b
            if a == b or key in seen:
                ok = False
                break
            seen.add(key)
            edges.append((a, b, 1.0))
        if ok:
            edges.sort(key=lambda e: (e[0], e[1]))
            return Graph(n=n, edges=edges)
    raise RuntimeError("random_regular_graph: failed to sample a simple graph")


# ---------------------------------------------------------------------- QPLIB


def _strip_comment(line: str) -> str:
    m = re.search(r"[#!]", line)
    return (line[: m.start()] if m else line).strip()


def parse_qplib(text: str) -> Dict[str, Any]:
    """Read the unconstrained binary subset of QPLIB (type xBN).

    Objective: 1/2 x^T Q0 x + b0^T x + q0 with a lower-triangular Q0.
    """
    lines = [l for l in (_strip_comment(raw) for raw in text.splitlines()) if l]
    p = 0
    name = lines[p]
    p += 1
    ptype = lines[p].split()[0].upper()
    p += 1
    if len(ptype) != 3 or ptype[1] != "B" or ptype[2] != "N":
        raise ValueError(f"parse_qplib: only unconstrained binary instances (xBN) are supported, got {ptype}")
    sense = lines[p].split()[0].lower()
    p += 1
    n = int(lines[p].split()[0])
    p += 1
    sign = -1.0 if sense.startswith("max") else 1.0
    qubo = create_qubo(n, 0.0)
    if ptype[0] != "L":
        nnz = int(lines[p].split()[0])
        p += 1
        for _ in range(nnz):
            tok = lines[p].split()
            p += 1
            i = int(tok[0]) - 1
            j = int(tok[1]) - 1
            v = float(tok[2])
            if not (0 <= i < n and 0 <= j < n):
                raise ValueError("parse_qplib: index out of range")
            if i == j:
                qubo.Q[i * n + i] += 0.5 * v
            else:
                qubo.Q[max(i, j) * n + min(i, j)] += v
    b_default = float(lines[p].split()[0])
    p += 1
    b_count = int(lines[p].split()[0])
    p += 1
    b = [b_default] * n
    for _ in range(b_count):
        tok = lines[p].split()
        p += 1
        b[int(tok[0]) - 1] = float(tok[1])
    for i in range(n):
        qubo.Q[i * n + i] += b[i]
    qubo.offset = float(lines[p].split()[0])
    if sign < 0:
        qubo.Q = [-v for v in qubo.Q]
        qubo.offset = -qubo.offset
    return {"name": name, "type": ptype, "sense": sense, "qubo": qubo}


def to_qplib(qubo: Qubo, name: str = "quboforge_instance") -> str:
    n, Q = qubo.n, qubo.Q
    entries: List[str] = []
    for i in range(n):
        for j in range(i):
            v = Q[i * n + j] + Q[j * n + i]
            if v != 0:
                entries.append(f"{i + 1} {j + 1} {repr(float(v))}")
    linear: List[str] = []
    for i in range(n):
        if Q[i * n + i] != 0:
            linear.append(f"{i + 1} {repr(float(Q[i * n + i]))}")
    out = [
        name,
        "QBN",
        "minimize",
        f"{n} # variables",
        f"{len(entries)} # nonzeros in lower triangle of Q0",
        *entries,
        "0.0 # default value for linear coefficients b0",
        f"{len(linear)} # non-default linear coefficients",
        *linear,
        f"{repr(float(qubo.offset))} # objective constant q0",
        "1.0E+30 # value of infinity",
        "0.0 # default primal start",
        "0 # non-default primal starts",
        "0 # non-default variable names",
    ]
    return "\n".join(out) + "\n"


__all__: Iterable[str] = (
    "Qubo", "Ising", "Graph", "Csr", "create_qubo", "create_ising", "qubo_from_matrix",
    "qubo_from_dict", "qubo_to_dict", "qubo_energy", "ising_energy", "spins_to_bits",
    "bits_to_spins", "qubo_to_ising", "ising_to_qubo", "as_ising", "verify_equivalence",
    "to_csr", "local_fields", "energy_from_fields", "parse_dimacs", "to_dimacs",
    "max_cut_to_ising", "cut_value", "random_graph", "random_regular_graph",
    "parse_qplib", "to_qplib",
)

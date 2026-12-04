# SPDX-License-Identifier: Apache-2.0
"""Shift rostering compiler (mirror of src/compilers/shift_rostering.mjs).

x_{e,d,s} = 1 if employee e works shift s on day d (only where available):

    H = A sum_{d,s} (sum_e x_eds - r_ds)^2                  coverage
      + B sum_{e,d} sum_{s<s'} x_eds x_eds'                 at most one shift per day
      + C sum_{e,d} sum_{(s,s') forbidden} x_eds x_e(d+1)s' minimum rest (11 h)
      + W sum_e (sum_{d,s} x_eds - T)^2                     fair workload
      + P sum_{(e,d,s) avoided} x_eds                       preferences

Decoding always returns a roster without hard violations.
"""

from __future__ import annotations

from typing import Any, Dict, List, Mapping, Optional, Sequence

from ..baselines import simulated_annealing, tabu_search
from ..qubo_ising import create_qubo, qubo_energy, qubo_to_ising, spins_to_bits
from ..rng import now
from ..sb import simulated_bifurcation

DEFAULT_SHIFTS = [
    {"id": "M", "label": "Sabah", "label_en": "Morning", "start": 7, "end": 15},
    {"id": "E", "label": "Akşam", "label_en": "Evening", "start": 15, "end": 23},
    {"id": "N", "label": "Gece", "label_en": "Night", "start": 23, "end": 31},
]


def normalise_roster(data: Mapping[str, Any]) -> Dict[str, Any]:
    shifts = [{"index": i, "id": str(s["id"]), "start": float(s["start"]), "end": float(s["end"])}
              for i, s in enumerate(data.get("shifts") or DEFAULT_SHIFTS)]
    S = len(shifts)
    if not S:
        raise ValueError("roster: at least one shift is required")
    for s in shifts:
        if not s["end"] > s["start"]:
            raise ValueError(f"roster: shift {s['id']} needs start < end")
    demand_in = data.get("demand")
    if not isinstance(demand_in, (list, tuple)) or not demand_in:
        raise ValueError('roster: "demand" must be a non-empty list of days')
    demand: List[List[int]] = []
    for d, row in enumerate(demand_in):
        if len(row) != S:
            raise ValueError(f"roster: demand row {d} must have {S} entries")
        demand.append([max(0, int(v)) for v in row])
    D = len(demand)

    def shift_index(v: Any) -> int:
        if isinstance(v, int):
            return v
        for s in shifts:
            if s["id"] == str(v):
                return s["index"]
        raise ValueError(f'roster: unknown shift "{v}"')

    employees = []
    for i, e in enumerate(data.get("employees") or []):
        unavailable = set()
        for entry in e.get("unavailable", []) or []:
            items = list(entry) if isinstance(entry, (list, tuple)) else [entry]
            if len(items) == 1:
                for k in range(S):
                    unavailable.add((int(items[0]), k))
            else:
                unavailable.add((int(items[0]), shift_index(items[1])))
        employees.append({
            "index": i, "id": str(e.get("id", i + 1)), "name": e.get("name", str(e.get("id", i + 1))),
            "max_shifts": max(0, int(e.get("max_shifts", e.get("maxShifts", D)))),
            "unavailable": unavailable, "avoid": {shift_index(s) for s in e.get("avoid", []) or []},
        })
    if not employees:
        raise ValueError("roster: no employees")
    min_rest = float(data.get("min_rest_hours", data.get("minRestHours", 11)))
    forbidden = [(s, s2) for s in range(S) for s2 in range(S) if 24 + shifts[s2]["start"] - shifts[s]["end"] < min_rest]
    total = sum(sum(row) for row in demand)
    return {
        "shifts": shifts, "demand": demand, "employees": employees, "E": len(employees), "D": D, "S": S,
        "min_rest": min_rest, "forbidden": forbidden, "forbidden_set": set(forbidden),
        "total_demand": total, "target": total / len(employees),
    }


def _available(problem: Mapping[str, Any], e: int, d: int, s: int) -> bool:
    return (d, s) not in problem["employees"][e]["unavailable"]


def build_roster_qubo(problem: Mapping[str, Any], coverage_penalty: float = 4.0, daily_penalty: float = 6.0,
                      rest_penalty: float = 6.0, fairness_weight: float = 0.5, avoid_penalty: float = 1.0) -> Dict[str, Any]:
    E, D, S, demand = problem["E"], problem["D"], problem["S"], problem["demand"]
    index: Dict[tuple, int] = {}
    variables: List[Dict[str, int]] = []
    for e in range(E):
        for d in range(D):
            for s in range(S):
                if _available(problem, e, d, s):
                    index[(e, d, s)] = len(variables)
                    variables.append({"e": e, "d": d, "s": s})
    n = len(variables)
    qubo = create_qubo(n, 0.0)
    Q = qubo.Q

    def add(a: int, b: int, w: float) -> None:
        if a == b:
            Q[a * n + a] += w
        else:
            Q[a * n + b] += 0.5 * w
            Q[b * n + a] += 0.5 * w

    def square(members: Sequence[int], target: float, weight: float) -> None:
        for i, a in enumerate(members):
            add(a, a, weight * (1 - 2 * target))
            for b in members[i + 1:]:
                add(a, b, 2 * weight)
        qubo.offset += weight * target * target

    for d in range(D):
        for s in range(S):
            square([index[(e, d, s)] for e in range(E) if (e, d, s) in index], demand[d][s], coverage_penalty)
    for e in range(E):
        all_vars: List[int] = []
        for d in range(D):
            day = [index[(e, d, s)] for s in range(S) if (e, d, s) in index]
            for i, a in enumerate(day):
                for b in day[i + 1:]:
                    add(a, b, daily_penalty)
            all_vars.extend(day)
            if d + 1 < D:
                for s, s2 in problem["forbidden"]:
                    if (e, d, s) in index and (e, d + 1, s2) in index:
                        add(index[(e, d, s)], index[(e, d + 1, s2)], rest_penalty)
            for s in problem["employees"][e]["avoid"]:
                if (e, d, s) in index:
                    add(index[(e, d, s)], index[(e, d, s)], avoid_penalty)
        square(all_vars, problem["target"], fairness_weight)
    return {"qubo": qubo, "vars": variables, "variables": n,
            "penalties": {"A": coverage_penalty, "B": daily_penalty, "C": rest_penalty, "W": fairness_weight, "P": avoid_penalty}}


def evaluate_roster(problem: Mapping[str, Any], assignments: Sequence[Mapping[str, int]]) -> Dict[str, Any]:
    E, D, S, demand = problem["E"], problem["D"], problem["S"], problem["demand"]
    cover = [[0] * S for _ in range(D)]
    per_day: List[List[List[int]]] = [[[] for _ in range(D)] for _ in range(E)]
    loads = [0] * E
    unavailable = 0
    avoided = 0
    for a in assignments:
        e, d, s = a["e"], a["d"], a["s"]
        cover[d][s] += 1
        per_day[e][d].append(s)
        loads[e] += 1
        if not _available(problem, e, d, s):
            unavailable += 1
        if s in problem["employees"][e]["avoid"]:
            avoided += 1
    shortfall = sum(max(0, demand[d][s] - cover[d][s]) for d in range(D) for s in range(S))
    overstaff = sum(max(0, cover[d][s] - demand[d][s]) for d in range(D) for s in range(S))
    double_shifts = sum(max(0, len(per_day[e][d]) - 1) for e in range(E) for d in range(D))
    rest = 0
    for e in range(E):
        for d in range(D - 1):
            for s in per_day[e][d]:
                for s2 in per_day[e][d + 1]:
                    if (s, s2) in problem["forbidden_set"]:
                        rest += 1
    max_viol = sum(max(0, loads[e] - problem["employees"][e]["max_shifts"]) for e in range(E))
    mean = sum(loads) / E
    deviation = sum((l - problem["target"]) ** 2 for l in loads)
    std = (sum((l - mean) ** 2 for l in loads) / E) ** 0.5
    hard = double_shifts + rest + unavailable + max_viol
    return {
        "assignments": len(assignments), "shortfall": shortfall, "overstaff": overstaff, "double_shifts": double_shifts,
        "rest_violations": rest, "unavailable": unavailable, "max_shift_violations": max_viol, "avoided": avoided,
        "loads": loads, "load_spread": max(loads) - min(loads), "load_std": std, "deviation": deviation,
        "hard_violations": hard,
        "cost": 10000 * (shortfall + hard) + 10 * overstaff + 10 * deviation + 3 * avoided,
        "ok": hard == 0 and shortfall == 0 and overstaff == 0,
    }


class _State:
    def __init__(self, problem: Mapping[str, Any]) -> None:
        self.p = problem
        self.work: List[List[List[int]]] = [[[] for _ in range(problem["D"])] for _ in range(problem["E"])]
        self.cover = [[0] * problem["S"] for _ in range(problem["D"])]
        self.load = [0] * problem["E"]

    def can_take(self, e: int, d: int, s: int) -> bool:
        p = self.p
        if not _available(p, e, d, s) or self.work[e][d] or self.load[e] >= p["employees"][e]["max_shifts"]:
            return False
        if d > 0 and any((s0, s) in p["forbidden_set"] for s0 in self.work[e][d - 1]):
            return False
        if d + 1 < p["D"] and any((s, s1) in p["forbidden_set"] for s1 in self.work[e][d + 1]):
            return False
        return True

    def assign(self, e: int, d: int, s: int) -> None:
        self.work[e][d].append(s)
        self.cover[d][s] += 1
        self.load[e] += 1

    def unassign(self, e: int, d: int, s: int) -> None:
        self.work[e][d].remove(s)
        self.cover[d][s] -= 1
        self.load[e] -= 1

    def need(self, d: int, s: int) -> int:
        return self.p["demand"][d][s] - self.cover[d][s]

    def to_list(self) -> List[Dict[str, int]]:
        return [{"e": e, "d": d, "s": s} for e, days in enumerate(self.work) for d, lst in enumerate(days) for s in lst]


def greedy_roster(problem: Mapping[str, Any]) -> List[Dict[str, int]]:
    """Classical first-available roster: slots in calendar order, employees in list order."""
    st = _State(problem)
    for d in range(problem["D"]):
        for s in range(problem["S"]):
            for e in range(problem["E"]):
                if st.cover[d][s] >= problem["demand"][d][s]:
                    break
                if st.can_take(e, d, s):
                    st.assign(e, d, s)
    return st.to_list()


def repair_roster(problem: Mapping[str, Any], assignments: Sequence[Mapping[str, int]]) -> List[Dict[str, int]]:
    E, D, S = problem["E"], problem["D"], problem["S"]
    emp = problem["employees"]
    st = _State(problem)
    for a in assignments:
        if _available(problem, a["e"], a["d"], a["s"]):
            st.assign(a["e"], a["d"], a["s"])
    for e in range(E):
        for d in range(D):
            while len(st.work[e][d]) > 1:
                drop = st.work[e][d][0]
                for s in st.work[e][d]:
                    if st.need(d, s) < st.need(d, drop) or (st.need(d, s) == st.need(d, drop) and s in emp[e]["avoid"]):
                        drop = s
                st.unassign(e, d, drop)
    for e in range(E):
        for d in range(D - 1):
            if st.work[e][d] and st.work[e][d + 1]:
                a, b = st.work[e][d][0], st.work[e][d + 1][0]
                if (a, b) in problem["forbidden_set"]:
                    if st.need(d, a) < st.need(d + 1, b):
                        st.unassign(e, d, a)
                    else:
                        st.unassign(e, d + 1, b)
    for e in range(E):
        while st.load[e] > emp[e]["max_shifts"]:
            options = [(st.need(d, s), d, s) for d in range(D) for s in st.work[e][d]]
            _, d, s = min(options)
            st.unassign(e, d, s)
    for d in range(D):
        for s in range(S):
            while st.cover[d][s] > problem["demand"][d][s]:
                workers = [e for e in range(E) if s in st.work[e][d]]
                drop = max(workers, key=lambda e: (1 if s in emp[e]["avoid"] else 0, st.load[e], -e))
                st.unassign(drop, d, s)
    while True:
        best = None
        for d in range(D):
            for s in range(S):
                if st.need(d, s) <= 0:
                    continue
                cands = [e for e in range(E) if st.can_take(e, d, s)]
                if cands and (best is None or len(cands) < len(best[2])):
                    best = (d, s, cands)
        if best is None:
            break
        d, s, cands = best
        cands.sort(key=lambda e: (1 if s in emp[e]["avoid"] else 0, st.load[e], e))
        st.assign(cands[0], d, s)
    for _ in range(4 * E * D):
        moved = False
        for hi in sorted(range(E), key=lambda e: (-st.load[e], e)):
            for d in range(D):
                for s in list(st.work[hi][d]):
                    takers = [lo for lo in range(E) if lo != hi and st.load[lo] <= st.load[hi] - 2 and st.can_take(lo, d, s)
                              and not (s in emp[lo]["avoid"] and s not in emp[hi]["avoid"])]
                    if not takers:
                        continue
                    takers.sort(key=lambda e: (st.load[e], e))
                    st.unassign(hi, d, s)
                    st.assign(takers[0], d, s)
                    moved = True
                    break
                if moved:
                    break
            if moved:
                break
        if not moved:
            break
    return st.to_list()


def roster_grid(problem: Mapping[str, Any], assignments: Sequence[Mapping[str, int]]) -> List[List[int]]:
    grid = [[-1] * problem["D"] for _ in range(problem["E"])]
    for a in assignments:
        if grid[a["e"]][a["d"]] < 0:
            grid[a["e"]][a["d"]] = a["s"]
    return grid


def _plan(problem: Mapping[str, Any], assignments: List[Dict[str, int]], method: str) -> Dict[str, Any]:
    # evaluate_roster() reports "assignments" as a count; spread it first so the
    # assignment list itself is never overwritten by that number.
    return {
        "method": method,
        **evaluate_roster(problem, assignments),
        "assignment_count": len(assignments),
        "assignments": assignments,
        "grid": roster_grid(problem, assignments),
    }


def solve_roster(data: Mapping[str, Any], solver: str = "dsb", seed: int = 1, decode_top: int = 8,
                 safeguard: bool = True, sb: Optional[Mapping[str, Any]] = None,
                 sa: Optional[Mapping[str, Any]] = None, tabu: Optional[Mapping[str, Any]] = None) -> Dict[str, Any]:
    t0 = now()
    problem = normalise_roster(data)
    if solver not in ("dsb", "bsb", "sa", "tabu"):
        raise ValueError(f'roster: unknown solver "{solver}"')
    baseline = _plan(problem, greedy_roster(problem), "greedy-first-available")
    built = build_roster_qubo(problem)
    ising = qubo_to_ising(built["qubo"])
    if solver == "sa":
        result = simulated_annealing(ising, **{"sweeps": 500, "restarts": 8, "seed": seed, **(sa or {})})
    elif solver == "tabu":
        result = tabu_search(ising, **{"restarts": 4, "seed": seed, **(tabu or {})})
    else:
        result = simulated_bifurcation(ising, **{"mode": solver, "steps": 600, "n_trajectories": 32, "seed": seed, **(sb or {})})
    candidates: List[Sequence[int]] = []
    if result.get("trajectory_spins"):
        energies = result["trajectory_energies"]
        seen = set()
        for i in sorted(range(len(energies)), key=lambda a: energies[a]):
            key = tuple(result["trajectory_spins"][i])
            if key in seen:
                continue
            seen.add(key)
            candidates.append(result["trajectory_spins"][i])
            if len(candidates) >= decode_top:
                break
    else:
        candidates.append(result["spins"])
    best = None
    for spins in candidates:
        x = spins_to_bits(spins)
        raw = [built["vars"][v] for v in range(built["variables"]) if x[v]]
        repaired = repair_roster(problem, raw)
        ev = evaluate_roster(problem, repaired)
        if best is None or ev["cost"] < best["ev"]["cost"]:
            best = {"repaired": repaired, "ev": ev, "raw": evaluate_roster(problem, raw), "energy": qubo_energy(built["qubo"], x)}
    assert best is not None
    optimized = _plan(problem, best["repaired"], f"qubo-{solver}+repair")
    source = "qubo"
    if safeguard:
        reference = repair_roster(problem, baseline["assignments"])
        if evaluate_roster(problem, reference)["cost"] < optimized["cost"]:
            optimized = _plan(problem, reference, "greedy+repair")
            source = "heuristic"
    optimized["source"] = source
    return {
        "problem": {"employees": [e["id"] for e in problem["employees"]], "days": problem["D"], "total_demand": problem["total_demand"],
                    "min_rest_hours": problem["min_rest"], "forbidden": problem["forbidden"]},
        "baseline": baseline,
        "optimized": optimized,
        "qubo": {"solver": solver, "variables": built["variables"], "penalties": built["penalties"], "energy": best["energy"],
                 "raw_hard_violations": best["raw"]["hard_violations"], "solver_ms": result["elapsed_ms"]},
        "cost_saved": baseline["cost"] - optimized["cost"],
        "timing": {"total_ms": now() - t0},
    }


_NAMES = ["Ayşe", "Mehmet", "Elif", "Can", "Zeynep", "Burak", "Selin", "Emre", "Deniz", "Murat", "Gül", "Kerem", "Derya", "Onur"]
_UNAVAILABLE: Dict[str, List[List[Any]]] = {"Ayşe": [[0]], "Can": [[5], [6]], "Elif": [[2]], "Murat": [[3, "N"], [4, "N"]]}

ROSTER_PRESETS: Dict[str, Dict[str, Any]] = {
    "factory_3shift": {
        "key": "factory_3shift",
        "min_rest_hours": 11,
        "shifts": DEFAULT_SHIFTS,
        "demand": [[4, 3, 2], [4, 3, 2], [4, 3, 2], [4, 3, 2], [4, 3, 2], [3, 2, 2], [2, 2, 1]],
        "employees": [
            {"id": f"P{i + 1:02d}", "name": name, "max_shifts": 3 if name == "Gül" else 4 if name == "Derya" else 5,
             "unavailable": _UNAVAILABLE.get(name, []), "avoid": ["N"] if name in ("Zeynep", "Selin", "Gül") else []}
            for i, name in enumerate(_NAMES)
        ],
    },
}

__all__ = (
    "DEFAULT_SHIFTS", "normalise_roster", "build_roster_qubo", "evaluate_roster", "greedy_roster", "repair_roster",
    "roster_grid", "solve_roster", "ROSTER_PRESETS",
)

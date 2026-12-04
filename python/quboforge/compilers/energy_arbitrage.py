# SPDX-License-Identifier: Apache-2.0
"""Energy arbitrage compiler (mirror of src/compilers/energy_arbitrage.mjs).

PV (GES), a three-rate grid tariff, a battery and shiftable production batches
over one day in hourly slots. x_{j,t}: batch j starts at hour t; c_h / d_h: the
battery charges / discharges at full power during hour h. With
g_h = base_h - pv_h + sum_j P_j run_jh + P_b (c_h - d_h) the QUBO is

    sum_h [ pi_h g_h + rho_h g_h^2 ]                 convex surrogate of the true cost
  + A_j (sum_t x_jt - 1)^2 + B sum_h c_h d_h + S (sum_h eta_c P_b c_h - P_b / eta_d d_h)^2

pi_h = (price_h + export) / 2, rho_h = (price_h - export) / (4 G). Decoding
enforces the hard rules, an exact-cost local search polishes the result, and
every reported cost is the exact piecewise-linear cost.
"""

from __future__ import annotations

import math
from typing import Any, Dict, List, Mapping, Optional, Sequence

from ..baselines import simulated_annealing, tabu_search
from ..qubo_ising import create_qubo, qubo_energy, qubo_to_ising, spins_to_bits
from ..rng import now
from ..sb import simulated_bifurcation

_EPS = 1e-9

DEFAULT_TARIFF = [
    {"id": "T1", "label": "Gece", "from": 22, "to": 6, "price": 2.2},
    {"id": "T2", "label": "Gündüz", "from": 6, "to": 17, "price": 3.6},
    {"id": "T3", "label": "Puant", "from": 17, "to": 22, "price": 5.8},
]


def _in_band(band: Mapping[str, Any], h: int) -> bool:
    f, t = band["from"], band["to"]
    return f <= h < t if f < t else (h >= f or h < t)


def normalise_energy(data: Mapping[str, Any]) -> Dict[str, Any]:
    pv = [float(v) for v in data.get("pv", [])]
    base = [float(v) for v in data.get("base_load", data.get("baseLoad", []))]
    H = len(pv)
    if not H or len(base) != H:
        raise ValueError('energy: "pv" and "base_load" must be lists of the same non-zero length')
    if any(v < 0 for v in pv + base):
        raise ValueError("energy: power values must be >= 0")
    bands = [dict(b, **{"from": int(b["from"]), "to": int(b["to"]), "price": float(b["price"])}) for b in data.get("tariff") or DEFAULT_TARIFF]
    price: List[float] = []
    band: List[int] = []
    for h in range(H):
        k = next((i for i, b in enumerate(bands) if _in_band(b, h % 24)), -1)
        if k < 0:
            raise ValueError(f"energy: no tariff band covers hour {h}")
        band.append(k)
        price.append(bands[k]["price"])
    bat = data.get("battery") or {}
    battery = {"capacity": float(bat.get("capacity", 0)), "power": float(bat.get("power", 0)),
               "efficiency": float(bat.get("efficiency", 0.9)), "initial": float(bat.get("initial", 0)), "min": float(bat.get("min", 0))}
    if not (battery["capacity"] >= 0 and battery["power"] >= 0 and 0 < battery["efficiency"] <= 1):
        raise ValueError("energy: invalid battery")
    if battery["initial"] < battery["min"] - _EPS or battery["initial"] > battery["capacity"] + _EPS:
        raise ValueError("energy: initial state of charge outside [min, capacity]")
    battery["eta_c"] = battery["eta_d"] = math.sqrt(battery["efficiency"])
    jobs = []
    for i, j in enumerate(data.get("jobs") or []):
        job = {"index": i, "id": str(j.get("id", i + 1)), "duration": int(j["duration"]), "power": float(j["power"]),
               "earliest": max(0, int(j.get("earliest", 0))), "latest": min(H, int(j.get("latest", H)))}
        if job["duration"] < 1 or job["power"] < 0:
            raise ValueError(f"energy: batch {job['id']} needs duration >= 1 and power >= 0")
        if job["latest"] - job["earliest"] < job["duration"]:
            raise ValueError(f"energy: batch {job['id']} does not fit in its time window")
        job["starts"] = list(range(job["earliest"], job["latest"] - job["duration"] + 1))
        jobs.append(job)
    return {"H": H, "pv": pv, "base": base, "bands": bands, "price": price, "band": band,
            "export_price": float(data.get("export_price", data.get("exportPrice", 0))), "battery": battery, "jobs": jobs}


def simulate_energy(problem: Mapping[str, Any], schedule: Mapping[str, Sequence[int]]) -> Dict[str, Any]:
    H, b = problem["H"], problem["battery"]
    job_load = [0.0] * H
    for j, job in enumerate(problem["jobs"]):
        t = schedule["starts"][j]
        for h in range(t, min(H, t + job["duration"])):
            job_load[h] += job["power"]
    soc = b["initial"]
    cost = imp = exp = peak = 0.0
    soc_min = soc_max = soc
    hourly = []
    for h in range(H):
        m = schedule["modes"][h] if h < len(schedule["modes"]) else 0
        charge = b["power"] if m > 0 else 0.0
        discharge = b["power"] if m < 0 else 0.0
        soc += charge * b["eta_c"] - discharge / b["eta_d"]
        soc_min, soc_max = min(soc_min, soc), max(soc_max, soc)
        load = problem["base"][h] + job_load[h]
        grid = load - problem["pv"][h] + charge - discharge
        c = grid * problem["price"][h] if grid > 0 else grid * problem["export_price"]
        cost += c
        if grid > 0:
            imp += grid
        else:
            exp -= grid
        peak = max(peak, grid)
        hourly.append({"h": h, "load": load, "pv": problem["pv"][h], "grid": grid, "soc": soc, "mode": m, "cost": c})
    pv_total = sum(problem["pv"])
    return {"cost": cost, "import_kwh": imp, "export_kwh": exp, "peak_kw": peak, "soc_min": soc_min, "soc_max": soc_max,
            "final_soc": soc, "self_consumption_pct": 100.0 * (pv_total - min(pv_total, exp)) / pv_total if pv_total > 0 else 100.0,
            "hourly": hourly}


def fix_battery(problem: Mapping[str, Any], modes: Sequence[int]) -> List[int]:
    H, b = problem["H"], problem["battery"]
    out = [(1 if m > 0 else -1 if m < 0 else 0) for m in list(modes)[:H]] + [0] * max(0, H - len(modes))
    if not (b["power"] > 0 and b["capacity"] > 0):
        return [0] * H
    for _ in range(2 * H + 2):
        soc = b["initial"]
        for h in range(H):
            if out[h] > 0 and soc + b["power"] * b["eta_c"] > b["capacity"] + _EPS:
                out[h] = 0
            if out[h] < 0 and soc - b["power"] / b["eta_d"] < b["min"] - _EPS:
                out[h] = 0
            soc += b["power"] * b["eta_c"] if out[h] > 0 else (-b["power"] / b["eta_d"] if out[h] < 0 else 0.0)
        if soc >= b["initial"] - 1e-6 or -1 not in out:
            break
        out[len(out) - 1 - out[::-1].index(-1)] = 0
    return out


def validate_energy(data: Mapping[str, Any], schedule: Mapping[str, Sequence[int]]) -> Dict[str, Any]:
    problem = data if "price" in data and "jobs" in data and "H" in data else normalise_energy(data)
    errors: List[str] = []
    bad_starts = sum(1 for j, job in enumerate(problem["jobs"]) if schedule["starts"][j] not in job["starts"])
    if bad_starts:
        errors.append(f"{bad_starts} batch(es) outside their window")
    sim = simulate_energy(problem, schedule)
    b = problem["battery"]
    soc_violations = sum(1 for row in sim["hourly"] if row["soc"] < b["min"] - 1e-6 or row["soc"] > b["capacity"] + 1e-6)
    if soc_violations:
        errors.append(f"{soc_violations} hour(s) with state of charge outside [min, capacity]")
    final_short = sim["final_soc"] < b["initial"] - 1e-6
    if final_short:
        errors.append("final state of charge below the initial one")
    return {"ok": not errors, "errors": errors, "bad_starts": bad_starts, "soc_violations": soc_violations, "final_short": final_short}


def build_energy_qubo(problem: Mapping[str, Any], penalty_scale: float = 2.0, balance_weight: Optional[float] = None) -> Dict[str, Any]:
    H, b, jobs = problem["H"], problem["battery"], problem["jobs"]
    variables: List[Dict[str, Any]] = [{"kind": "job", "j": j, "t": t} for j, job in enumerate(jobs) for t in job["starts"]]
    use_battery = b["power"] > 0 and b["capacity"] > 0
    c_idx: List[int] = []
    d_idx: List[int] = []
    if use_battery:
        for h in range(H):
            c_idx.append(len(variables))
            variables.append({"kind": "charge", "h": h})
            d_idx.append(len(variables))
            variables.append({"kind": "discharge", "h": h})
    n = len(variables)
    qubo = create_qubo(n, 0.0)
    Q = qubo.Q

    def add(a: int, c: int, w: float) -> None:
        if a == c:
            Q[a * n + a] += w
        else:
            Q[a * n + c] += 0.5 * w
            Q[c * n + a] += 0.5 * w

    k = [problem["base"][h] - problem["pv"][h] for h in range(H)]
    G = max(10.0, sum(abs(v) for v in k) / H)
    max_price = max(problem["price"])
    rho_max = (max_price - problem["export_price"]) / (4 * G)
    k_max = max(abs(v) for v in k)
    affects: List[List[tuple]] = [[] for _ in range(H)]
    for idx, v in enumerate(variables):
        if v["kind"] == "job":
            job = jobs[v["j"]]
            for h in range(v["t"], v["t"] + job["duration"]):
                affects[h].append((idx, job["power"]))
        elif v["kind"] == "charge":
            affects[v["h"]].append((idx, b["power"]))
        else:
            affects[v["h"]].append((idx, -b["power"]))
    for h in range(H):
        pi = (problem["price"][h] + problem["export_price"]) / 2
        rho = max(0.0, problem["price"][h] - problem["export_price"]) / (4 * G)
        qubo.offset += pi * k[h] + rho * k[h] * k[h]
        lst = affects[h]
        for a, (va, ca) in enumerate(lst):
            add(va, va, pi * ca + 2 * rho * k[h] * ca + rho * ca * ca)
            for vb, cb in lst[a + 1:]:
                add(va, vb, 2 * rho * ca * cb)
    A = [penalty_scale * (job["power"] * job["duration"] * (max_price + rho_max * (2 * k_max + job["power"]))) + 1 for job in jobs]
    offset_idx = 0
    for j, job in enumerate(jobs):
        members = list(range(offset_idx, offset_idx + len(job["starts"])))
        offset_idx += len(job["starts"])
        for a, va in enumerate(members):
            add(va, va, -A[j])
            for vb in members[a + 1:]:
                add(va, vb, 2 * A[j])
        qubo.offset += A[j]
    B = S = 0.0
    if use_battery:
        B = penalty_scale * b["power"] * (max_price + rho_max * (2 * k_max + b["power"])) + 1
        S = balance_weight if balance_weight is not None else max_price / b["power"]
        energy = []
        for h in range(H):
            add(c_idx[h], d_idx[h], B)
            energy.append((c_idx[h], b["power"] * b["eta_c"]))
            energy.append((d_idx[h], -b["power"] / b["eta_d"]))
        for a, (va, ea) in enumerate(energy):
            add(va, va, S * ea * ea)
            for vb, eb in energy[a + 1:]:
                add(va, vb, 2 * S * ea * eb)
    return {"qubo": qubo, "vars": variables, "variables": n, "penalties": {"A": A, "B": B, "S": S, "G": G, "rho_max": rho_max}}


def baseline_energy(problem: Mapping[str, Any]) -> Dict[str, List[int]]:
    """Earliest start for every batch; battery charges on PV surplus, discharges in the most expensive band."""
    H, b = problem["H"], problem["battery"]
    starts = [job["earliest"] for job in problem["jobs"]]
    job_load = [0.0] * H
    for j, job in enumerate(problem["jobs"]):
        for h in range(starts[j], starts[j] + job["duration"]):
            job_load[h] += job["power"]
    top = max(problem["price"])
    modes = [0] * H
    soc = b["initial"]
    for h in range(H):
        net = problem["base"][h] + job_load[h] - problem["pv"][h]
        if b["power"] > 0 and net < 0 and soc + b["power"] * b["eta_c"] <= b["capacity"] + _EPS:
            modes[h] = 1
        elif b["power"] > 0 and problem["price"][h] >= top and net > 0 and soc - b["power"] / b["eta_d"] >= max(b["min"], b["initial"]) - _EPS:
            modes[h] = -1
        soc += b["power"] * b["eta_c"] if modes[h] > 0 else (-b["power"] / b["eta_d"] if modes[h] < 0 else 0.0)
    return {"starts": starts, "modes": fix_battery(problem, modes)}


def local_search_energy(problem: Mapping[str, Any], schedule: Mapping[str, Sequence[int]], passes: int = 6) -> Dict[str, Any]:
    cur = {"starts": list(schedule["starts"]), "modes": fix_battery(problem, schedule["modes"])}
    cur_cost = simulate_energy(problem, cur)["cost"]
    moves = 0
    for _ in range(passes):
        improved = False
        for j, job in enumerate(problem["jobs"]):
            for t in job["starts"]:
                if t == cur["starts"][j]:
                    continue
                starts = list(cur["starts"])
                starts[j] = t
                cost = simulate_energy(problem, {"starts": starts, "modes": cur["modes"]})["cost"]
                if cost < cur_cost - 1e-9:
                    cur, cur_cost, improved, moves = {"starts": starts, "modes": cur["modes"]}, cost, True, moves + 1
        if problem["battery"]["power"] > 0:
            for h in range(problem["H"]):
                for m in (-1, 0, 1):
                    if m == cur["modes"][h]:
                        continue
                    modes = list(cur["modes"])
                    modes[h] = m
                    fixed = fix_battery(problem, modes)
                    if fixed[h] != m:
                        continue
                    cost = simulate_energy(problem, {"starts": cur["starts"], "modes": fixed})["cost"]
                    if cost < cur_cost - 1e-9:
                        cur, cur_cost, improved, moves = {"starts": cur["starts"], "modes": fixed}, cost, True, moves + 1
        if not improved:
            break
    return {"schedule": cur, "cost": cur_cost, "moves": moves}


def solve_energy(data: Mapping[str, Any], solver: str = "dsb", seed: int = 1, decode_top: int = 6, local_search: bool = True,
                 safeguard: bool = True, sb: Optional[Mapping[str, Any]] = None, sa: Optional[Mapping[str, Any]] = None,
                 tabu: Optional[Mapping[str, Any]] = None) -> Dict[str, Any]:
    t0 = now()
    problem = normalise_energy(data)
    if solver not in ("dsb", "bsb", "sa", "tabu"):
        raise ValueError(f'energy: unknown solver "{solver}"')
    base = baseline_energy(problem)
    baseline = dict(simulate_energy(problem, base), schedule=base, method="earliest-start+rule-battery")
    reference = local_search_energy(problem, base)
    built = build_energy_qubo(problem)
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
            if key not in seen:
                seen.add(key)
                candidates.append(result["trajectory_spins"][i])
            if len(candidates) >= decode_top:
                break
    else:
        candidates.append(result["spins"])
    best = None
    for spins in candidates:
        x = spins_to_bits(spins)
        starts = [job["earliest"] for job in problem["jobs"]]
        modes = [0] * problem["H"]
        chosen: List[List[int]] = [[] for _ in problem["jobs"]]
        for idx, v in enumerate(built["vars"]):
            if not x[idx]:
                continue
            if v["kind"] == "job":
                chosen[v["j"]].append(v["t"])
            elif v["kind"] == "charge":
                modes[v["h"]] += 1
            else:
                modes[v["h"]] -= 1
        conflicts = 0
        for j, job in enumerate(problem["jobs"]):
            if len(chosen[j]) == 1:
                starts[j] = chosen[j][0]
                continue
            conflicts += 1
            options = chosen[j] or job["starts"]
            fixed = fix_battery(problem, modes)
            starts[j] = min(options, key=lambda t: simulate_energy(problem, {"starts": starts[:j] + [t] + starts[j + 1:], "modes": fixed})["cost"])
        decoded = {"starts": starts, "modes": fix_battery(problem, modes)}
        decoded_cost = simulate_energy(problem, decoded)["cost"]
        polished = local_search_energy(problem, decoded) if local_search else {"schedule": decoded, "cost": decoded_cost, "moves": 0}
        if best is None or polished["cost"] < best["polished"]["cost"]:
            best = {"decoded_cost": decoded_cost, "conflicts": conflicts, "polished": polished, "energy": qubo_energy(built["qubo"], x)}
    assert best is not None
    schedule = best["polished"]["schedule"]
    source = "qubo"
    if safeguard and reference["cost"] < best["polished"]["cost"] - 1e-9:
        schedule, source = reference["schedule"], "heuristic"
    optimized = dict(simulate_energy(problem, schedule), schedule=schedule, source=source)
    return {
        "baseline": baseline,
        "optimized": optimized,
        "qubo_decoded": {"cost": best["decoded_cost"], "conflicts": best["conflicts"], "local_search_moves": best["polished"]["moves"]},
        "reference": {"cost": reference["cost"], "moves": reference["moves"]},
        "qubo": {"solver": solver, "variables": built["variables"], "energy": best["energy"], "solver_ms": result["elapsed_ms"]},
        "validation": {"baseline": validate_energy(problem, base), "optimized": validate_energy(problem, schedule)},
        "saving": baseline["cost"] - optimized["cost"],
        "timing": {"total_ms": now() - t0},
    }


_PV_SHAPE = [0, 0, 0, 0, 0, 0, 0.03, 0.12, 0.28, 0.45, 0.6, 0.7, 0.74, 0.72, 0.63, 0.48, 0.3, 0.13, 0.03, 0, 0, 0, 0, 0]
_BASE = [60, 60, 60, 60, 60, 60, 90, 140, 140, 140, 140, 140, 140, 140, 140, 140, 140, 140, 110, 110, 110, 110, 70, 70]

ENERGY_PRESETS: Dict[str, Dict[str, Any]] = {
    "factory_ges": {
        "key": "factory_ges",
        "pv_peak_kw": 400,
        "pv": [round(400 * f) for f in _PV_SHAPE],
        "base_load": _BASE,
        "tariff": DEFAULT_TARIFF,
        "export_price": 2.0,
        "battery": {"capacity": 400, "power": 100, "efficiency": 0.9, "initial": 80, "min": 40},
        "jobs": [
            {"id": "J1", "label": "Isıl işlem fırını", "duration": 3, "power": 180, "earliest": 0, "latest": 24},
            {"id": "J2", "label": "Kompresör dolumu", "duration": 2, "power": 90, "earliest": 6, "latest": 20},
            {"id": "J3", "label": "Pres hattı partisi", "duration": 4, "power": 150, "earliest": 6, "latest": 22},
            {"id": "J4", "label": "Boya kurutma", "duration": 3, "power": 120, "earliest": 0, "latest": 24},
            {"id": "J5", "label": "Soğuk oda ön soğutma", "duration": 2, "power": 80, "earliest": 10, "latest": 24},
            {"id": "J6", "label": "CNC partisi", "duration": 4, "power": 110, "earliest": 7, "latest": 19},
        ],
    },
}

__all__ = (
    "DEFAULT_TARIFF", "normalise_energy", "simulate_energy", "fix_battery", "validate_energy", "build_energy_qubo",
    "baseline_energy", "local_search_energy", "solve_energy", "ENERGY_PRESETS",
)

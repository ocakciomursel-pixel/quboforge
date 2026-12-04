# SPDX-License-Identifier: Apache-2.0
"""3D container / truck loading compiler (mirror of src/compilers/bin_packing_3d.mjs).

Extreme-point packing (Crainic, Perboli, Tadei 2008) under several orderings,
placement rules and rotation rules, with a base-support requirement and a
weight limit, produces candidate container loads; an exact-cover QUBO chooses
which loads to ship. validate_load is an independent checker with a zero 3D
intersection-volume test. Coordinates: x along the length, y across, z up (mm, kg).
"""

from __future__ import annotations

import math
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

from ..baselines import simulated_annealing, tabu_search
from ..qubo_ising import qubo_energy, qubo_to_ising, spins_to_bits
from ..rng import make_rng, now
from ..sb import simulated_bifurcation
from .cutting_stock import build_cover_qubo

_EPS = 1e-6
Box = Dict[str, Any]


def _orientations(t: Mapping[str, Any], c: Mapping[str, float]) -> List[Tuple[float, float, float]]:
    l, w, h = t["l"], t["w"], t["h"]
    if t["rotate"] == "none":
        lst = [(l, w, h)]
    elif t["rotate"] == "upright":
        lst = [(l, w, h), (w, l, h)]
    else:
        lst = [(l, w, h), (w, l, h), (l, h, w), (h, l, w), (w, h, l), (h, w, l)]
    out: List[Tuple[float, float, float]] = []
    for o in lst:
        if o in out:
            continue
        if o[0] <= c["l"] + _EPS and o[1] <= c["w"] + _EPS and o[2] <= c["h"] + _EPS:
            out.append(o)
    return out


def normalise_load(data: Mapping[str, Any]) -> Dict[str, Any]:
    c = data.get("container") or {}
    container = {"l": float(c["l"]), "w": float(c["w"]), "h": float(c["h"]), "max_weight": float(c.get("max_weight", c.get("maxWeight", math.inf)))}
    if not (container["l"] > 0 and container["w"] > 0 and container["h"] > 0):
        raise ValueError("3D loading: container dimensions must be positive")
    min_support = min(1.0, max(0.0, float(data.get("min_support", data.get("minSupport", 0.75)))))
    types: List[Dict[str, Any]] = []
    seen = set()
    for b in data["boxes"]:
        bid = str(b["id"])
        if bid in seen:
            raise ValueError(f'3D loading: duplicate box id "{bid}"')
        seen.add(bid)
        qty = int(b.get("qty", 1))
        rotate = b.get("rotate") if b.get("rotate") in ("none", "upright", "all") else "upright"
        t = {"index": len(types), "id": bid, "label": b.get("label", bid), "l": float(b["l"]), "w": float(b["w"]),
             "h": float(b["h"]), "weight": float(b.get("weight", 0)), "qty": qty, "rotate": rotate}
        if not (t["l"] > 0 and t["w"] > 0 and t["h"] > 0) or t["weight"] < 0:
            raise ValueError(f"3D loading: box {bid} has invalid size or weight")
        if qty <= 0:
            continue
        t["orientations"] = _orientations(t, container)
        if not t["orientations"]:
            raise ValueError(f"3D loading: box {bid} does not fit in the container")
        if t["weight"] > container["max_weight"]:
            raise ValueError(f"3D loading: box {bid} is heavier than the container limit")
        types.append(t)
    if not types:
        raise ValueError("3D loading: no boxes to load")
    box_volume = sum(t["l"] * t["w"] * t["h"] * t["qty"] for t in types)
    return {
        "container": container, "min_support": min_support, "types": types, "demand": [t["qty"] for t in types],
        "box_volume": box_volume, "box_weight": sum(t["weight"] * t["qty"] for t in types),
        "container_volume": container["l"] * container["w"] * container["h"],
    }


def _overlap(a0: float, a1: float, b0: float, b1: float) -> float:
    return max(0.0, min(a1, b1) - max(a0, b0))


def intersection_volume(a: Mapping[str, float], b: Mapping[str, float]) -> float:
    return (_overlap(a["x"], a["x"] + a["dx"], b["x"], b["x"] + b["dx"]) * _overlap(a["y"], a["y"] + a["dy"], b["y"], b["y"] + b["dy"])
            * _overlap(a["z"], a["z"] + a["dz"], b["z"], b["z"] + b["dz"]))


def support_ratio(box: Mapping[str, float], others: Sequence[Mapping[str, float]]) -> float:
    if box["z"] <= _EPS:
        return 1.0
    area = 0.0
    for o in others:
        if o is box or abs(o["z"] + o["dz"] - box["z"]) > _EPS:
            continue
        area += _overlap(box["x"], box["x"] + box["dx"], o["x"], o["x"] + o["dx"]) * _overlap(box["y"], box["y"] + box["dy"], o["y"], o["y"] + o["dy"])
    return area / (box["dx"] * box["dy"])


RULES = {
    "blb": lambda p, o: (p[2], p[1], p[0], o[2]),
    "wall": lambda p, o: (p[0], p[2], p[1], o[2]),
    "row": lambda p, o: (p[0], p[1], p[2], o[2]),
}


def _finish(boxes: List[Box], problem: Mapping[str, Any]) -> Dict[str, Any]:
    used = sum(b["dx"] * b["dy"] * b["dz"] for b in boxes)
    return {"boxes": boxes, "used_volume": used, "weight": sum(b["weight"] for b in boxes),
            "fill_pct": 100.0 * used / problem["container_volume"]}


def pack_extreme_points(problem: Mapping[str, Any], items: Sequence[Mapping[str, Any]], rule: str = "blb",
                        rotation: bool = True, container_rule: str = "first") -> List[Dict[str, Any]]:
    C = problem["container"]
    key = RULES[rule]
    containers: List[Dict[str, Any]] = []

    def fits(c: Mapping[str, Any], p: Sequence[float], o: Sequence[float]) -> bool:
        if p[0] + o[0] > C["l"] + _EPS or p[1] + o[1] > C["w"] + _EPS or p[2] + o[2] > C["h"] + _EPS:
            return False
        cand = {"x": p[0], "y": p[1], "z": p[2], "dx": o[0], "dy": o[1], "dz": o[2]}
        if any(intersection_volume(cand, b) > _EPS for b in c["boxes"]):
            return False
        return support_ratio(cand, c["boxes"]) >= problem["min_support"] - _EPS

    for t in items:
        opts = t["orientations"] if rotation else [t["orientations"][0]]
        choice = None
        for ci, c in enumerate(containers):
            if c["weight"] + t["weight"] > C["max_weight"] + _EPS:
                continue
            for p in c["eps"]:
                for o in opts:
                    if not fits(c, p, o):
                        continue
                    k = ((0 if container_rule == "best" else ci),) + key(p, o)
                    if choice is None or k < choice[0]:
                        choice = (k, ci, p, o)
            if choice is not None and container_rule != "best":
                break
        if choice is None:
            containers.append({"boxes": [], "eps": [(0.0, 0.0, 0.0)], "weight": 0.0})
            ci = len(containers) - 1
            for o in opts:
                if fits(containers[ci], (0.0, 0.0, 0.0), o):
                    k = (0,) + key((0.0, 0.0, 0.0), o)
                    if choice is None or k < choice[0]:
                        choice = (k, ci, (0.0, 0.0, 0.0), o)
        assert choice is not None
        _, ci, p, o = choice
        c = containers[ci]
        box = {"x": p[0], "y": p[1], "z": p[2], "dx": o[0], "dy": o[1], "dz": o[2], "id": t["id"], "label": t["label"],
               "type": t["index"], "weight": t["weight"]}
        c["boxes"].append(box)
        c["weight"] += t["weight"]
        nxt: List[Tuple[float, float, float]] = []
        for q in list(c["eps"]) + [(p[0] + o[0], p[1], p[2]), (p[0], p[1] + o[1], p[2]), (p[0], p[1], p[2] + o[2])]:
            if q[0] >= C["l"] - _EPS or q[1] >= C["w"] - _EPS or q[2] >= C["h"] - _EPS or q in nxt:
                continue
            inside = any(b["x"] - _EPS <= q[0] < b["x"] + b["dx"] - _EPS and b["y"] - _EPS <= q[1] < b["y"] + b["dy"] - _EPS
                         and b["z"] - _EPS <= q[2] < b["z"] + b["dz"] - _EPS for b in c["boxes"])
            if not inside:
                nxt.append(q)
        c["eps"] = nxt
    return [_finish(c["boxes"], problem) for c in containers]


ORDERS = {
    "volume": lambda t: -(t["l"] * t["w"] * t["h"]),
    "base": lambda t: (-(t["l"] * t["w"]), -t["h"]),
    "height": lambda t: (-t["h"], -(t["l"] * t["w"])),
    "weight": lambda t: (-t["weight"], -(t["l"] * t["w"] * t["h"])),
}


def _expand(types: Sequence[Mapping[str, Any]], counts: Optional[Sequence[int]] = None) -> List[Mapping[str, Any]]:
    return [t for t in types for _ in range(counts[t["index"]] if counts is not None else t["qty"])]


def _order(items: Sequence[Mapping[str, Any]], config: Mapping[str, Any]) -> List[Mapping[str, Any]]:
    if config.get("jitter"):
        rng = make_rng(config["jitter_seed"])
        keyed = [(t["l"] * t["w"] * t["h"] * (1 + config["jitter"] * (rng.next() - 0.5) * 2), t) for t in items]
        keyed.sort(key=lambda kt: -kt[0])
        return [t for _, t in keyed]
    return sorted(items, key=ORDERS[config.get("order") or "volume"])


def make_load_plan(containers: List[Dict[str, Any]], problem: Mapping[str, Any], method: str) -> Dict[str, Any]:
    used = sum(c["used_volume"] for c in containers)
    return {"method": method, "containers": containers, "container_count": len(containers), "used_volume": used,
            "fill_pct": 100.0 * used / (len(containers) * problem["container_volume"]) if containers else 0.0,
            "max_weight": max((c["weight"] for c in containers), default=0.0)}


def baseline_load(problem: Mapping[str, Any]) -> List[Dict[str, Any]]:
    """Classical single pass: volume-descending first fit, bottom-left-back, no rotation."""
    return pack_extreme_points(problem, _order(_expand(problem["types"]), {"order": "volume"}), "blb", rotation=False)


def run_load_heuristics(problem: Mapping[str, Any], counts: Optional[Sequence[int]] = None, random_runs: int = 12,
                        seed: int = 7, light: bool = False) -> List[Dict[str, Any]]:
    items = _expand(problem["types"], counts)
    if not items:
        return []
    configs: List[Dict[str, Any]] = []
    for order in (("volume", "base") if light else tuple(ORDERS)):
        for rule in (("blb", "wall") if light else tuple(RULES)):
            configs.append({"order": order, "rule": rule, "rotation": True})
            if not light:
                configs.append({"order": order, "rule": rule, "rotation": False})
    rng = make_rng(seed)
    rules = list(RULES)
    for _ in range(random_runs):
        configs.append({"jitter": 0.2 + 0.5 * rng.next(), "jitter_seed": 1 + rng.int(10 ** 9), "rule": rules[rng.int(len(rules))],
                        "rotation": True, "container_rule": "best" if rng.next() < 0.3 else "first"})
    return [{"name": f"ep-{'random' if c.get('jitter') else c['order']}-{c['rule']}-{'rot' if c['rotation'] else 'fixed'}",
             "containers": pack_extreme_points(problem, _order(items, c), c["rule"], c["rotation"], c.get("container_rule", "first"))}
            for c in configs]


def _rank(runs: Sequence[Dict[str, Any]]) -> List[Dict[str, Any]]:
    return sorted(runs, key=lambda r: (len(r["containers"]), min(c["used_volume"] for c in r["containers"])))


def validate_load(data: Mapping[str, Any], plan: Mapping[str, Any]) -> Dict[str, Any]:
    problem = data if "container_volume" in data else normalise_load(data)
    C = problem["container"]
    by_id = {t["id"]: t for t in problem["types"]}
    errors: List[str] = []
    produced: Dict[str, int] = {}
    counts = {"intersections": 0, "out_of_bounds": 0, "wrong_orientation": 0, "overweight": 0, "unsupported": 0}
    for ci, c in enumerate(plan["containers"]):
        boxes = c["boxes"]
        weight = 0.0
        for a, b in enumerate(boxes):
            produced[b["id"]] = produced.get(b["id"], 0) + 1
            t = by_id.get(b["id"])
            weight += t["weight"] if t else 0.0
            if (b["x"] < -_EPS or b["y"] < -_EPS or b["z"] < -_EPS or b["x"] + b["dx"] > C["l"] + _EPS
                    or b["y"] + b["dy"] > C["w"] + _EPS or b["z"] + b["dz"] > C["h"] + _EPS):
                counts["out_of_bounds"] += 1
                errors.append(f"container {ci + 1}: box {b['id']} leaves the container")
            if t is None:
                errors.append(f"container {ci + 1}: unknown box {b['id']}")
            elif not any(abs(o[0] - b["dx"]) < _EPS and abs(o[1] - b["dy"]) < _EPS and abs(o[2] - b["dz"]) < _EPS for o in t["orientations"]):
                counts["wrong_orientation"] += 1
                errors.append(f"container {ci + 1}: box {b['id']} has a forbidden orientation or size")
            for other in boxes[a + 1:]:
                if intersection_volume(b, other) > _EPS:
                    counts["intersections"] += 1
                    errors.append(f"container {ci + 1}: boxes {b['id']} and {other['id']} intersect")
            if support_ratio(b, boxes) < problem["min_support"] - _EPS:
                counts["unsupported"] += 1
                errors.append(f"container {ci + 1}: box {b['id']} is not supported")
        if weight > C["max_weight"] + _EPS:
            counts["overweight"] += 1
            errors.append(f"container {ci + 1}: weight {weight} kg exceeds {C['max_weight']} kg")
    missing = sum(max(0, t["qty"] - produced.get(t["id"], 0)) for t in problem["types"])
    extra = sum(max(0, produced.get(t["id"], 0) - t["qty"]) for t in problem["types"])
    if missing:
        errors.append(f"{missing} box(es) missing")
    if extra:
        errors.append(f"{extra} surplus box(es)")
    return {"ok": not errors, "errors": errors[:20], "missing": missing, "extra": extra, **counts}


def solve_load_3d(data: Mapping[str, Any], solver: str = "dsb", seed: int = 1, random_runs: int = 12, max_patterns: int = 80,
                  safeguard: bool = True, decode_top: int = 6, sb: Optional[Mapping[str, Any]] = None,
                  sa: Optional[Mapping[str, Any]] = None, tabu: Optional[Mapping[str, Any]] = None) -> Dict[str, Any]:
    t0 = now()
    problem = normalise_load(data)
    if solver not in ("dsb", "bsb", "sa", "tabu"):
        raise ValueError(f'3D loading: unknown solver "{solver}"')
    baseline = make_load_plan(baseline_load(problem), problem, "ffd-blb-fixed")
    ranked = _rank(run_load_heuristics(problem, random_runs=random_runs, seed=seed + 6))
    best_heuristic = make_load_plan(ranked[0]["containers"], problem, ranked[0]["name"])
    n_types = len(problem["types"])
    unique: Dict[Tuple[int, ...], Dict[str, Any]] = {}
    for rank, run in enumerate(ranked):
        for c in run["containers"]:
            cnt = [0] * n_types
            for b in c["boxes"]:
                cnt[b["type"]] += 1
            key = tuple(cnt)
            if key not in unique:
                unique[key] = {"counts": key, "container": c, "used_volume": c["used_volume"], "rank": rank}
    entries = sorted(unique.values(), key=lambda e: (0 if e["rank"] < 3 else 1, -e["used_volume"]))
    patterns: List[Dict[str, Any]] = []
    for e in entries:
        cap = 2
        for k in range(n_types):
            if e["counts"][k]:
                cap = min(cap, problem["demand"][k] // e["counts"][k])
        for _ in range(max(1, cap)):
            if len(patterns) >= max_patterns and e["rank"] >= 3:
                break
            patterns.append(e)
    qubo = build_cover_qubo(problem, patterns)
    ising = qubo_to_ising(qubo)
    if solver == "sa":
        result = simulated_annealing(ising, **{"sweeps": 500, "restarts": 8, "seed": seed, **(sa or {})})
    elif solver == "tabu":
        result = tabu_search(ising, **{"restarts": 4, "seed": seed, **(tabu or {})})
    else:
        result = simulated_bifurcation(ising, **{"mode": solver, "steps": 500, "n_trajectories": 32, "seed": seed, **(sb or {})})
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
        remaining = list(problem["demand"])
        chosen = sorted((patterns[p] for p in range(len(patterns)) if x[p]), key=lambda pat: -pat["used_volume"])
        containers: List[Dict[str, Any]] = []
        dropped = 0
        for pat in chosen:
            if any(pat["counts"][k] > remaining[k] for k in range(n_types)):
                dropped += 1
                continue
            for k in range(n_types):
                remaining[k] -= pat["counts"][k]
            containers.append(dict(pat["container"], boxes=[dict(b) for b in pat["container"]["boxes"]]))
        repaired = sum(remaining)
        if repaired:
            containers.extend(_rank(run_load_heuristics(problem, counts=remaining, random_runs=4, seed=seed + 9, light=True))[0]["containers"])
        energy = qubo_energy(qubo, x)
        if best is None or len(containers) < len(best["containers"]) or (len(containers) == len(best["containers"]) and energy < best["energy"]):
            best = {"containers": containers, "dropped": dropped, "repaired": repaired, "selected": len(chosen), "energy": energy}
    assert best is not None
    qubo_plan = make_load_plan(best["containers"], problem, f"qubo-{solver}")
    optimized = qubo_plan
    source = "qubo"
    if safeguard and best_heuristic["container_count"] < qubo_plan["container_count"]:
        optimized, source = best_heuristic, "heuristic"
    optimized = dict(optimized, source=source)
    lower = max(1, math.ceil(problem["box_volume"] / problem["container_volume"] - 1e-9),
                math.ceil(problem["box_weight"] / problem["container"]["max_weight"] - 1e-9) if math.isfinite(problem["container"]["max_weight"]) else 1)
    return {
        "problem": {"container": problem["container"], "box_count": sum(problem["demand"]), "lower_bound_containers": lower,
                    "min_support": problem["min_support"]},
        "baseline": baseline, "best_heuristic": best_heuristic, "qubo_plan": qubo_plan, "optimized": optimized,
        "qubo": {"solver": solver, "variables": len(patterns), "selected": best["selected"], "dropped": best["dropped"],
                 "repaired_boxes": best["repaired"], "energy": best["energy"], "solver_ms": result["elapsed_ms"]},
        "validation": {"baseline": validate_load(problem, baseline), "optimized": validate_load(problem, optimized)},
        "containers_saved": baseline["container_count"] - optimized["container_count"],
        "timing": {"total_ms": now() - t0},
    }


LOAD_PRESETS: Dict[str, Dict[str, Any]] = {
    "container_20ft": {
        "key": "container_20ft",
        "container": {"l": 5898, "w": 2352, "h": 2393, "max_weight": 28000},
        "min_support": 0.75,
        "boxes": [
            {"id": "A", "label": "Buzdolabı kolisi", "l": 750, "w": 700, "h": 1850, "weight": 85, "qty": 14, "rotate": "upright"},
            {"id": "B", "label": "Çamaşır makinesi", "l": 700, "w": 650, "h": 900, "weight": 70, "qty": 16, "rotate": "upright"},
            {"id": "C", "label": "Yassı mobilya paketi", "l": 2000, "w": 600, "h": 150, "weight": 40, "qty": 12, "rotate": "all"},
            {"id": "D", "label": "Büyük koli", "l": 800, "w": 600, "h": 600, "weight": 30, "qty": 20, "rotate": "all"},
            {"id": "F", "label": "Paletli yük", "l": 1200, "w": 1000, "h": 1100, "weight": 450, "qty": 8, "rotate": "upright"},
        ],
    },
}

__all__ = (
    "normalise_load", "intersection_volume", "support_ratio", "pack_extreme_points", "make_load_plan", "baseline_load",
    "run_load_heuristics", "validate_load", "solve_load_3d", "LOAD_PRESETS",
)

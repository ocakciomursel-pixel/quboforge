# SPDX-License-Identifier: Apache-2.0
"""2D cutting-stock compiler (mirror of src/compilers/cutting_stock.mjs).

Pipeline
  1. Candidate sheet patterns come from many packing variations: guillotine
     free-rectangle splitting (fit rules x split rules), 2-stage and 3-stage
     guillotine strip packing in both orientations, Maximal-Rectangles
     (BSSF / BAF / BLSF / bottom-left) in the "free" cut mode, and a tail repack
     that tries to empty the k least-used sheets into k - 1 sheets.
  2. Choosing which patterns to cut is an exact-cover problem:
        H(x) = alpha * sum_p c_p x_p + lambda * sum_k (sum_p A_kp x_p - d_k)^2
  3. The QUBO is solved (dSB by default) and decoded into an always-valid plan:
     over-producing patterns are dropped and the uncovered remainder is packed
     by the best constructive heuristic.

Kerf handling: every part is inflated by the kerf on its right/top side and the
sheet by one kerf, so two parts are at least one kerf apart while parts may
touch the sheet border.

Cut modes: "guillotine" (panel saw, glass, shear; the default) only admits
layouts produced by edge-to-edge cuts, and validate_plan checks that property;
"free" also admits Maximal-Rectangles layouts (laser, plasma, router).
"""

from __future__ import annotations

import math
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence, Tuple

from ..baselines import simulated_annealing, tabu_search
from ..qubo_ising import Qubo, create_qubo, qubo_energy, qubo_to_ising, spins_to_bits
from ..rng import make_rng, now
from ..sb import simulated_bifurcation

Problem = Dict[str, Any]
Sheet = Dict[str, Any]
PartType = Dict[str, Any]

CUT_MODES = ("guillotine", "free")
_EPS = 1e-9

# -------------------------------------------------------------------- inputs


def normalise_input(data: Mapping[str, Any]) -> Problem:
    sheet = {"w": float(data["sheet"]["w"]), "h": float(data["sheet"]["h"])}
    kerf = float(data.get("kerf", 0) or 0)
    if not (sheet["w"] > 0 and sheet["h"] > 0):
        raise ValueError("cutting stock: sheet size must be positive")
    if not kerf >= 0:
        raise ValueError("cutting stock: kerf must be >= 0")
    mode = data.get("cut_mode", data.get("cutMode"))
    cut_mode = "free" if mode == "free" else "guillotine"
    types: List[PartType] = []
    seen = set()
    for part in data["parts"]:
        pid = str(part["id"])
        if pid in seen:
            raise ValueError(f'cutting stock: duplicate part id "{pid}"')
        seen.add(pid)
        w = float(part["w"])
        h = float(part["h"])
        qty = int(math.floor(float(part.get("qty", 1))))
        if not (w > 0 and h > 0):
            raise ValueError(f"cutting stock: part {pid} has a non-positive size")
        if qty <= 0:
            continue
        rotate = part.get("rotate", True) is not False
        fits_upright = w <= sheet["w"] and h <= sheet["h"]
        fits_rotated = rotate and h <= sheet["w"] and w <= sheet["h"]
        if not fits_upright and not fits_rotated:
            raise ValueError(f"cutting stock: part {pid} ({w} x {h}) does not fit on the sheet")
        label = part.get("label")
        types.append({
            "index": len(types), "id": pid, "label": pid if label is None else label,
            "w": w, "h": h, "qty": qty, "rotate": rotate,
        })
    if not types:
        raise ValueError("cutting stock: no parts to cut")
    demand = [t["qty"] for t in types]
    part_area = sum(t["w"] * t["h"] * t["qty"] for t in types)
    return {
        "sheet": sheet, "kerf": kerf, "cut_mode": cut_mode, "types": types, "demand": demand,
        "part_area": part_area, "sheet_area": sheet["w"] * sheet["h"],
    }


def _as_problem(data: Mapping[str, Any]) -> Problem:
    return data if "types" in data else normalise_input(data)  # type: ignore[return-value]


def _expand_items(types: Sequence[PartType], counts: Optional[Sequence[int]] = None) -> List[PartType]:
    items: List[PartType] = []
    for t in types:
        qty = counts[t["index"]] if counts is not None else t["qty"]
        for _ in range(qty):
            items.append(t)
    return items


def _orientations(t: PartType, sheet: Mapping[str, float]) -> List[Tuple[float, float, bool]]:
    out: List[Tuple[float, float, bool]] = []
    if t["w"] <= sheet["w"] and t["h"] <= sheet["h"]:
        out.append((t["w"], t["h"], False))
    if t["rotate"] and t["w"] != t["h"] and t["h"] <= sheet["w"] and t["w"] <= sheet["h"]:
        out.append((t["h"], t["w"], True))
    return out


def _finish_sheet(placements: List[Dict[str, Any]], problem: Problem) -> Sheet:
    used = sum(p["w"] * p["h"] for p in placements)
    return {"placements": placements, "used_area": used, "waste_pct": 100.0 * (1.0 - used / problem["sheet_area"])}


def make_plan(sheets: List[Sheet], problem: Problem, method: str, **extra: Any) -> Dict[str, Any]:
    used = sum(s["used_area"] for s in sheets)
    total = len(sheets) * problem["sheet_area"]
    plan = {
        "method": method,
        "sheets": sheets,
        "sheet_count": len(sheets),
        "used_area": used,
        "total_area": total,
        "waste_pct": 100.0 * (1.0 - used / total) if total > 0 else 0.0,
    }
    plan.update(extra)
    return plan


def _placement(x: float, y: float, w: float, h: float, t: PartType, rotated: bool) -> Dict[str, Any]:
    return {"x": x, "y": y, "w": w, "h": h, "id": t["id"], "label": t["label"], "rotated": rotated, "type": t["index"]}


# ------------------------------------------------------------ shelf (FFDH)


def pack_shelf_ffd(problem: Problem, items: Optional[Sequence[PartType]] = None) -> List[Sheet]:
    """Classical single-pass First-Fit Decreasing Height shelf packing."""
    sheet, kerf = problem["sheet"], problem["kerf"]
    W = sheet["w"] + kerf
    H = sheet["h"] + kerf
    source = items if items is not None else _expand_items(problem["types"])
    entries: List[Dict[str, Any]] = []
    for t in source:
        w, h, rotated = t["w"], t["h"], False
        flat = t["rotate"] and h > w and h <= sheet["w"] and w <= sheet["h"]
        must_rotate = not (w <= sheet["w"] and h <= sheet["h"])
        if flat or must_rotate:
            w, h = h, w
            rotated = True
        entries.append({"t": t, "w": w, "h": h, "rotated": rotated})
    entries.sort(key=lambda e: (-e["h"], -e["w"]))
    sheets: List[Dict[str, Any]] = []
    for it in entries:
        iw = it["w"] + kerf
        ih = it["h"] + kerf
        placed = False
        for sh in sheets:
            for shelf in sh["shelves"]:
                if ih <= shelf["height"] and shelf["x"] + iw <= W:
                    sh["placements"].append(_placement(shelf["x"], shelf["y"], it["w"], it["h"], it["t"], it["rotated"]))
                    shelf["x"] += iw
                    placed = True
                    break
            if placed:
                break
            if sh["top"] + ih <= H:
                sh["shelves"].append({"y": sh["top"], "height": ih, "x": iw})
                sh["placements"].append(_placement(0.0, sh["top"], it["w"], it["h"], it["t"], it["rotated"]))
                sh["top"] += ih
                placed = True
                break
        if not placed:
            sheets.append({
                "shelves": [{"y": 0.0, "height": ih, "x": iw}],
                "top": ih,
                "placements": [_placement(0.0, 0.0, it["w"], it["h"], it["t"], it["rotated"])],
            })
    return [_finish_sheet(s["placements"], problem) for s in sheets]


# ---------------------------------------------------------------- guillotine

ORDERINGS: Dict[str, Callable[[PartType], Any]] = {
    "area": lambda t: -(t["w"] * t["h"]),
    "maxside": lambda t: (-max(t["w"], t["h"]), -(t["w"] * t["h"])),
    "height": lambda t: (-min(t["w"], t["h"]), -(t["w"] * t["h"])),
    "perimeter": lambda t: -(t["w"] + t["h"]),
    "width": lambda t: (-t["w"], -t["h"]),
}

FIT_RULES: Dict[str, Callable[[float, float, float, float], float]] = {
    "baf": lambda rw, rh, iw, ih: rw * rh - iw * ih,
    "bssf": lambda rw, rh, iw, ih: min(rw - iw, rh - ih),
    "blsf": lambda rw, rh, iw, ih: max(rw - iw, rh - ih),
}

# True means a horizontal split (the top remainder spans the full width); False
# a vertical split (the right remainder spans the full height).
SPLIT_RULES: Dict[str, Callable[[float, float, float, float], bool]] = {
    "slas": lambda rw, rh, iw, ih: rw - iw <= rh - ih,
    "llas": lambda rw, rh, iw, ih: rw - iw > rh - ih,
    "sas": lambda rw, rh, iw, ih: rw <= rh,
    "las": lambda rw, rh, iw, ih: rw > rh,
    "maxas": lambda rw, rh, iw, ih: max((rw - iw) * ih, rw * (rh - ih)) >= max((rw - iw) * rh, iw * (rh - ih)),
    "minas": lambda rw, rh, iw, ih: min((rw - iw) * ih, rw * (rh - ih)) <= min((rw - iw) * rh, iw * (rh - ih)),
}


def pack_guillotine(problem: Problem, items: Sequence[PartType], config: Optional[Mapping[str, Any]] = None) -> List[Sheet]:
    """Guillotine free-rectangle packing (every placement is one edge-to-edge cut)."""
    cfg = config or {}
    sheet, kerf = problem["sheet"], problem["kerf"]
    W = sheet["w"] + kerf
    H = sheet["h"] + kerf
    fit = FIT_RULES[cfg.get("fit") or "baf"]
    split = SPLIT_RULES[cfg.get("split") or "slas"]
    best_sheet = cfg.get("sheet_rule") == "best"
    sheets: List[Dict[str, Any]] = []
    for t in items:
        orientations = _orientations(t, sheet)
        choice: Optional[Tuple[float, int, int, float, float, bool]] = None
        for si, sh in enumerate(sheets):
            for fi, r in enumerate(sh["free"]):
                for w, h, rotated in orientations:
                    iw = w + kerf
                    ih = h + kerf
                    if iw > r[2] + _EPS or ih > r[3] + _EPS:
                        continue
                    score = fit(r[2], r[3], iw, ih)
                    if choice is None or score < choice[0]:
                        choice = (score, si, fi, w, h, rotated)
            if choice is not None and not best_sheet:
                break
        if choice is None:
            sheets.append({"free": [[0.0, 0.0, W, H]], "placements": []})
            si = len(sheets) - 1
            for w, h, rotated in orientations:
                score = fit(W, H, w + kerf, h + kerf)
                if choice is None or score < choice[0]:
                    choice = (score, si, 0, w, h, rotated)
        assert choice is not None
        _, si, fi, w, h, rotated = choice
        target = sheets[si]
        rx, ry, rw, rh = target["free"].pop(fi)
        iw = w + kerf
        ih = h + kerf
        target["placements"].append(_placement(rx, ry, w, h, t, rotated))
        dw = rw - iw
        dh = rh - ih
        if split(rw, rh, iw, ih):
            if dw > _EPS:
                target["free"].append([rx + iw, ry, dw, ih])
            if dh > _EPS:
                target["free"].append([rx, ry + ih, rw, dh])
        else:
            if dw > _EPS:
                target["free"].append([rx + iw, ry, dw, rh])
            if dh > _EPS:
                target["free"].append([rx, ry + ih, iw, dh])
    return [_finish_sheet(s["placements"], problem) for s in sheets]


# ------------------------------------------------------- 2/3-stage guillotine


def pack_staged(problem: Problem, items: Sequence[PartType], config: Optional[Mapping[str, Any]] = None) -> List[Sheet]:
    """Staged guillotine strip packing (strips, columns, stacked parts + trim).

    config: orientation 'horizontal' | 'vertical', stages 2 | 3, prefer 'flat' | 'tall'.
    The vertical variant works on the transposed sheet and transposes back.
    """
    cfg = config or {}
    vertical = cfg.get("orientation") == "vertical"
    stack = cfg.get("stages", 3) != 2
    prefer_tall = cfg.get("prefer") == "tall"
    kerf = problem["kerf"]
    S = {"w": problem["sheet"]["h"], "h": problem["sheet"]["w"]} if vertical else problem["sheet"]
    W = S["w"] + kerf
    H = S["h"] + kerf
    entries = []
    for t in items:
        opts = [((h, w, rot) if vertical else (w, h, rot)) for w, h, rot in _orientations(t, problem["sheet"])]
        opts.sort(key=lambda o: -o[1] if prefer_tall else o[1])
        entries.append((t, opts))
    entries.sort(key=lambda e: (-e[1][0][1], -e[1][0][0]))
    sheets: List[Dict[str, Any]] = []

    def put(sh: Dict[str, Any], t: PartType, o: Tuple[float, float, bool], cx: float, cy: float) -> None:
        if vertical:
            sh["placements"].append(_placement(cy, cx, o[1], o[0], t, o[2]))
        else:
            sh["placements"].append(_placement(cx, cy, o[0], o[1], t, o[2]))

    for t, opts in entries:
        done = False
        for sh in sheets:
            for strip in sh["strips"]:
                for o in opts:
                    iw = o[0] + kerf
                    ih = o[1] + kerf
                    if ih > strip["h"] + _EPS:
                        continue
                    if stack:
                        col = next((c for c in strip["cols"] if iw <= c["w"] + _EPS and c["used"] + ih <= strip["h"] + _EPS), None)
                        if col is not None:
                            put(sh, t, o, col["x"], strip["y"] + col["used"])
                            col["used"] += ih
                            done = True
                            break
                    if strip["x"] + iw <= W + _EPS:
                        put(sh, t, o, strip["x"], strip["y"])
                        strip["cols"].append({"x": strip["x"], "w": iw, "used": ih})
                        strip["x"] += iw
                        done = True
                        break
                if done:
                    break
            if done:
                break
            for o in opts:
                iw = o[0] + kerf
                ih = o[1] + kerf
                if sh["top"] + ih <= H + _EPS and iw <= W + _EPS:
                    strip = {"y": sh["top"], "h": ih, "x": iw, "cols": [{"x": 0.0, "w": iw, "used": ih}]}
                    sh["strips"].append(strip)
                    sh["top"] += ih
                    put(sh, t, o, 0.0, strip["y"])
                    done = True
                    break
            if done:
                break
        if not done:
            o = opts[0]
            iw = o[0] + kerf
            ih = o[1] + kerf
            sh = {"strips": [{"y": 0.0, "h": ih, "x": iw, "cols": [{"x": 0.0, "w": iw, "used": ih}]}], "top": ih, "placements": []}
            sheets.append(sh)
            put(sh, t, o, 0.0, 0.0)
    return [_finish_sheet(s["placements"], problem) for s in sheets]


# ------------------------------------------------------------ maximal rects

MAXRECT_RULES: Dict[str, Callable[[Sequence[float], float, float], Tuple[float, float]]] = {
    "bssf": lambda r, iw, ih: (min(r[2] - iw, r[3] - ih), max(r[2] - iw, r[3] - ih)),
    "blsf": lambda r, iw, ih: (max(r[2] - iw, r[3] - ih), min(r[2] - iw, r[3] - ih)),
    "baf": lambda r, iw, ih: (r[2] * r[3] - iw * ih, min(r[2] - iw, r[3] - ih)),
    "bl": lambda r, iw, ih: (r[1] + ih, r[0]),
}


def split_max_rects(free: Sequence[Sequence[float]], u: Sequence[float]) -> List[List[float]]:
    """Split every free rectangle [x, y, w, h] hit by u into maximal remainders, then prune."""
    ux, uy, uw, uh = u
    out: List[List[float]] = []
    for f in free:
        fx, fy, fw, fh = f
        if ux >= fx + fw - _EPS or ux + uw <= fx + _EPS or uy >= fy + fh - _EPS or uy + uh <= fy + _EPS:
            out.append(list(f))
            continue
        if ux > fx + _EPS:
            out.append([fx, fy, ux - fx, fh])
        if ux + uw < fx + fw - _EPS:
            out.append([ux + uw, fy, fx + fw - (ux + uw), fh])
        if uy > fy + _EPS:
            out.append([fx, fy, fw, uy - fy])
        if uy + uh < fy + fh - _EPS:
            out.append([fx, uy + uh, fw, fy + fh - (uy + uh)])
    keep: List[List[float]] = []
    for i, a in enumerate(out):
        contained = False
        for j, b in enumerate(out):
            if i == j:
                continue
            if a[0] >= b[0] - _EPS and a[1] >= b[1] - _EPS and a[0] + a[2] <= b[0] + b[2] + _EPS and a[1] + a[3] <= b[1] + b[3] + _EPS:
                same = all(abs(a[k] - b[k]) <= _EPS for k in range(4))
                if not same or j < i:
                    contained = True
                    break
        if not contained:
            keep.append(a)
    return keep


def pack_max_rects(problem: Problem, items: Sequence[PartType], config: Optional[Mapping[str, Any]] = None) -> List[Sheet]:
    """Maximal-Rectangles packing (Jylanki 2010); used only in the free cut mode."""
    cfg = config or {}
    sheet, kerf = problem["sheet"], problem["kerf"]
    W = sheet["w"] + kerf
    H = sheet["h"] + kerf
    score = MAXRECT_RULES[cfg.get("fit") or "bssf"]
    best_sheet = cfg.get("sheet_rule") == "best"
    sheets: List[Dict[str, Any]] = []

    def better(a: Tuple[float, float], b: Optional[Tuple[float, float]]) -> bool:
        return b is None or a[0] < b[0] - _EPS or (abs(a[0] - b[0]) <= _EPS and a[1] < b[1])

    for t in items:
        orientations = _orientations(t, sheet)
        choice: Optional[Dict[str, Any]] = None
        for si, sh in enumerate(sheets):
            for r in sh["free"]:
                for w, h, rotated in orientations:
                    iw = w + kerf
                    ih = h + kerf
                    if iw > r[2] + _EPS or ih > r[3] + _EPS:
                        continue
                    s = score(r, iw, ih)
                    if better(s, choice["s"] if choice else None):
                        choice = {"si": si, "x": r[0], "y": r[1], "w": w, "h": h, "rotated": rotated, "s": s}
            if choice is not None and not best_sheet:
                break
        if choice is None:
            sheets.append({"free": [[0.0, 0.0, W, H]], "placements": []})
            r = sheets[-1]["free"][0]
            for w, h, rotated in orientations:
                s = score(r, w + kerf, h + kerf)
                if better(s, choice["s"] if choice else None):
                    choice = {"si": len(sheets) - 1, "x": 0.0, "y": 0.0, "w": w, "h": h, "rotated": rotated, "s": s}
        assert choice is not None
        target = sheets[choice["si"]]
        target["placements"].append(_placement(choice["x"], choice["y"], choice["w"], choice["h"], t, choice["rotated"]))
        target["free"] = split_max_rects(target["free"], (choice["x"], choice["y"], choice["w"] + kerf, choice["h"] + kerf))
    return [_finish_sheet(s["placements"], problem) for s in sheets]


# ------------------------------------------------------- guillotine checker


def is_guillotine_layout(rects: Sequence[Mapping[str, float]]) -> bool:
    """True when a recursive sequence of edge-to-edge cuts separates all rectangles."""
    eps = 1e-6

    def rec(lst: List[Mapping[str, float]]) -> bool:
        if len(lst) <= 1:
            return True
        for axis, size in (("x", "w"), ("y", "h")):
            for c in sorted({r[axis] + r[size] for r in lst}):
                lo: List[Mapping[str, float]] = []
                hi: List[Mapping[str, float]] = []
                ok = True
                for r in lst:
                    if r[axis] + r[size] <= c + eps:
                        lo.append(r)
                    elif r[axis] >= c - eps:
                        hi.append(r)
                    else:
                        ok = False
                        break
                if ok and lo and hi:
                    return rec(lo) and rec(hi)
        return False

    return rec(list(rects))


# --------------------------------------------------------- heuristic runs


def _pack_with(problem: Problem, items: Sequence[PartType], config: Mapping[str, Any]) -> List[Sheet]:
    packer = config.get("packer")
    if packer == "maxrects":
        return pack_max_rects(problem, items, config)
    if packer == "staged":
        return pack_staged(problem, items, config)
    return pack_guillotine(problem, items, config)


def _config_name(config: Mapping[str, Any]) -> str:
    if config.get("packer") == "staged":
        return f"staged{config['stages']}-{config['orientation']}-{config['prefer']}"
    order = "random" if config.get("jitter") else config.get("order")
    if config.get("packer") == "maxrects":
        return f"maxrects-{order}-{config['fit']}-{config['sheet_rule']}"
    return f"guillotine-{order}-{config['fit']}-{config['split']}-{config['sheet_rule']}"


def _heuristic_configs(problem: Problem, random_runs: int, seed: int, light: bool) -> List[Dict[str, Any]]:
    free = problem["cut_mode"] == "free"
    configs: List[Dict[str, Any]] = []
    orders = ["area", "maxside"] if light else list(ORDERINGS)
    splits = ["slas", "llas", "maxas"] if light else list(SPLIT_RULES)
    for order in orders:
        for fit in FIT_RULES:
            for split in splits:
                configs.append({"packer": "guillotine", "order": order, "fit": fit, "split": split, "sheet_rule": "first"})
        configs.append({"packer": "guillotine", "order": order, "fit": "baf", "split": "slas", "sheet_rule": "best"})
        if free:
            for fit in MAXRECT_RULES:
                configs.append({"packer": "maxrects", "order": order, "fit": fit, "sheet_rule": "first"})
    for orientation in ("horizontal", "vertical"):
        for stages in ((3,) if light else (2, 3)):
            configs.append({"packer": "staged", "orientation": orientation, "stages": stages, "prefer": "flat"})
        if not light:
            configs.append({"packer": "staged", "orientation": orientation, "stages": 3, "prefer": "tall"})
    rng = make_rng(seed)
    fits = list(FIT_RULES)
    all_splits = list(SPLIT_RULES)
    max_fits = list(MAXRECT_RULES)
    for _ in range(random_runs):
        jitter = 0.15 + 0.5 * rng.next()
        jitter_seed = 1 + rng.int(10 ** 9)
        sheet_rule = "best" if rng.next() < 0.25 else "first"
        if free and rng.next() < 0.5:
            configs.append({"packer": "maxrects", "order": "area", "jitter": jitter, "jitter_seed": jitter_seed,
                            "fit": max_fits[rng.int(len(max_fits))], "sheet_rule": sheet_rule})
        else:
            configs.append({"packer": "guillotine", "order": "area", "jitter": jitter, "jitter_seed": jitter_seed,
                            "fit": fits[rng.int(len(fits))], "split": all_splits[rng.int(len(all_splits))],
                            "sheet_rule": sheet_rule})
    return configs


def _order_items(items: Sequence[PartType], config: Mapping[str, Any]) -> List[PartType]:
    if config.get("jitter"):
        rng = make_rng(config["jitter_seed"])
        keyed = [(t["w"] * t["h"] * (1 + config["jitter"] * (rng.next() - 0.5) * 2), t) for t in items]
        keyed.sort(key=lambda kt: -kt[0])
        return [t for _, t in keyed]
    return sorted(items, key=ORDERINGS[config.get("order") or "area"])


def _rank_runs(runs: Sequence[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Fewer sheets first; ties broken by the emptiest sheet (largest reusable offcut)."""
    return sorted(runs, key=lambda run: (len(run["sheets"]), min(s["used_area"] for s in run["sheets"])))


def repack_tail(problem: Problem, sheets: Sequence[Sheet], rounds: int = 12, seed: int = 3) -> List[Sheet]:
    """Try to empty the k least-used sheets (k = 2, 3) into k - 1 sheets; repeat while it works."""
    current = list(sheets)
    rng = make_rng(seed)
    if problem["cut_mode"] == "free":
        families = [{"packer": "maxrects", "fit": "bssf"}, {"packer": "maxrects", "fit": "baf"},
                    {"packer": "guillotine", "fit": "baf", "split": "maxas"}]
    else:
        families = [{"packer": "guillotine", "fit": "baf", "split": "slas"}, {"packer": "guillotine", "fit": "bssf", "split": "maxas"},
                    {"packer": "guillotine", "fit": "baf", "split": "llas"},
                    {"packer": "staged", "orientation": "horizontal", "stages": 3, "prefer": "flat"},
                    {"packer": "staged", "orientation": "vertical", "stages": 3, "prefer": "flat"}]
    attempts = 0
    for k in (2, 3):
        improved = True
        while improved and len(current) >= k and attempts < 64:
            improved = False
            attempts += 1
            order = sorted(range(len(current)), key=lambda i: current[i]["used_area"])
            tail = set(order[:k])
            if sum(current[i]["used_area"] for i in tail) > (k - 1) * problem["sheet_area"]:
                continue
            items = [problem["types"][p["type"]] for i in tail for p in current[i]["placements"]]
            found = None
            for r in range(rounds):
                if found is not None:
                    break
                config: Dict[str, Any] = {"order": "area"} if r == 0 else {"jitter": 0.2 + 0.6 * rng.next(), "jitter_seed": 1 + rng.int(10 ** 9)}
                lst = _order_items(items, config)
                for family in families:
                    out = _pack_with(problem, lst, dict(family, sheet_rule="first"))
                    if len(out) <= k - 1:
                        found = out
                        break
            if found is not None:
                current = [s for i, s in enumerate(current) if i not in tail] + found
                improved = True
    return current


def run_heuristics(
    problem: Problem,
    counts: Optional[Sequence[int]] = None,
    random_runs: int = 40,
    seed: int = 11,
    light: bool = False,
    repack: bool = True,
) -> List[Dict[str, Any]]:
    """Pack `counts` (default: full demand) with every heuristic; returns all runs."""
    items = _expand_items(problem["types"], counts)
    runs: List[Dict[str, Any]] = []
    if not items:
        return runs
    runs.append({"name": "shelf-ffd", "family": "shelf", "sheets": pack_shelf_ffd(problem, items)})
    for config in _heuristic_configs(problem, random_runs, seed, light):
        lst = items if config["packer"] == "staged" else _order_items(items, config)
        runs.append({"name": _config_name(config), "family": config["packer"], "sheets": _pack_with(problem, lst, config)})
    if repack:
        for i, run in enumerate(_rank_runs(runs)[: (2 if light else 4)]):
            sheets = repack_tail(problem, run["sheets"], rounds=6 if light else 12, seed=seed + 101 * (i + 1))
            if len(sheets) < len(run["sheets"]):
                runs.append({"name": f"{run['name']}+repack", "family": "repack", "sheets": sheets})
    return runs


def best_by_family(problem: Problem, runs: Sequence[Dict[str, Any]]) -> Dict[str, Dict[str, Any]]:
    out: Dict[str, Dict[str, Any]] = {}
    for run in _rank_runs(runs):
        if run["family"] not in out:
            out[run["family"]] = make_plan(run["sheets"], problem, run["name"])
    return out


# --------------------------------------------------------------- pattern pool


def _sheet_counts(sheet: Sheet, n_types: int) -> Tuple[int, ...]:
    counts = [0] * n_types
    for p in sheet["placements"]:
        counts[p["type"]] += 1
    return tuple(counts)


def build_pattern_pool(
    problem: Problem,
    runs: Sequence[Dict[str, Any]],
    max_patterns: int = 120,
    max_copies: int = 3,
    keep_runs: int = 3,
) -> Dict[str, Any]:
    """Build the candidate pattern pool; each copy of a pattern is one binary variable."""
    n_types = len(problem["types"])
    unique: Dict[Tuple[int, ...], Dict[str, Any]] = {}
    ranked = _rank_runs(runs)
    for rank, run in enumerate(ranked):
        for sheet in run["sheets"]:
            counts = _sheet_counts(sheet, n_types)
            entry = unique.get(counts)
            if entry is None:
                entry = {"key": counts, "counts": counts, "sheet": sheet, "used_area": sheet["used_area"],
                         "best_rank": rank, "seen_in_run": {}}
                unique[counts] = entry
            entry["seen_in_run"][rank] = entry["seen_in_run"].get(rank, 0) + 1
    entries = list(unique.values())
    for e in entries:
        cap = max_copies
        for k in range(n_types):
            if e["counts"][k] > 0:
                cap = min(cap, problem["demand"][k] // e["counts"][k])
        e["copies"] = max(1, cap)
        e["needed"] = 0
        for rank, times in e["seen_in_run"].items():
            if rank < keep_runs:
                e["needed"] = max(e["needed"], times)
    entries.sort(key=lambda e: (0 if e["needed"] > 0 else 1, -e["used_area"]))
    patterns: List[Dict[str, Any]] = []
    for e in entries:
        want = max(e["needed"], min(e["copies"], 2)) if e["needed"] > 0 else e["copies"]
        for c in range(want):
            if len(patterns) >= max_patterns and not e["needed"] > c:
                break
            patterns.append({"counts": e["counts"], "sheet": e["sheet"], "used_area": e["used_area"], "key": e["key"], "copy": c})
    return {"patterns": patterns, "unique_patterns": len(entries), "ranked": ranked}


# ----------------------------------------------------------------------- QUBO


def build_cover_qubo(problem: Mapping[str, Any], patterns: Sequence[Mapping[str, Any]], alpha: float = 1.0, lambda_: float = 2.0) -> Qubo:
    """H = alpha sum_p c_p x_p + lambda sum_k (sum_p A_kp x_p - d_k)^2 (c_p = pattern cost, default 1)."""
    P = len(patterns)
    d = problem["demand"]
    K = len(d)
    qubo = create_qubo(P, 0.0)
    for k in range(K):
        qubo.offset += lambda_ * d[k] * d[k]
    for p in range(P):
        ap = patterns[p]["counts"]
        diag = alpha * patterns[p].get("cost", 1.0)
        for k in range(K):
            if ap[k]:
                diag += lambda_ * (ap[k] * ap[k] - 2 * d[k] * ap[k])
        qubo.Q[p * P + p] = diag
        for q in range(p + 1, P):
            aq = patterns[q]["counts"]
            dot = 0
            for k in range(K):
                dot += ap[k] * aq[k]
            if dot:
                qubo.Q[p * P + q] = lambda_ * dot
                qubo.Q[q * P + p] = lambda_ * dot
    return qubo


def decode_selection(
    problem: Problem,
    patterns: Sequence[Dict[str, Any]],
    x: Sequence[int],
    repair_runs: int = 8,
    seed: int = 5,
) -> Dict[str, Any]:
    """Decode a pattern selection into a valid plan (drop over-production, repack the rest)."""
    K = len(problem["types"])
    remaining = list(problem["demand"])
    chosen = [patterns[p] for p in range(len(patterns)) if x[p]]
    chosen.sort(key=lambda pat: -pat["used_area"])
    sheets: List[Sheet] = []
    dropped = 0
    for pat in chosen:
        if any(pat["counts"][k] > remaining[k] for k in range(K)):
            dropped += 1
            continue
        for k in range(K):
            remaining[k] -= pat["counts"][k]
        copy = dict(pat["sheet"])
        copy["placements"] = [dict(pl) for pl in pat["sheet"]["placements"]]
        sheets.append(copy)
    repaired_parts = sum(remaining)
    if repaired_parts > 0:
        runs = run_heuristics(problem, counts=remaining, random_runs=repair_runs, seed=seed, light=True)
        sheets.extend(_rank_runs(runs)[0]["sheets"])
    return {
        "sheets": sheets, "selected": len(chosen), "dropped": dropped, "repaired_parts": repaired_parts,
        "exact_cover": dropped == 0 and repaired_parts == 0,
    }


# ----------------------------------------------------------------- validation


def validate_plan(data: Mapping[str, Any], plan: Mapping[str, Any]) -> Dict[str, Any]:
    """Independent geometric check: counts, bounds, sizes, kerf-separated non-overlap, guillotine."""
    problem = _as_problem(data)
    sheet, kerf, types = problem["sheet"], problem["kerf"], problem["types"]
    errors: List[str] = []
    produced: Dict[str, int] = {}
    overlaps = 0
    out_of_bounds = 0
    size_mismatch = 0
    non_guillotine = 0
    eps = 1e-6
    by_id = {t["id"]: t for t in types}
    for si, s in enumerate(plan["sheets"]):
        pl = s["placements"]
        for a in range(len(pl)):
            p = pl[a]
            produced[p["id"]] = produced.get(p["id"], 0) + 1
            if p["x"] < -eps or p["y"] < -eps or p["x"] + p["w"] > sheet["w"] + eps or p["y"] + p["h"] > sheet["h"] + eps:
                out_of_bounds += 1
                errors.append(f"sheet {si + 1}: part {p['id']} leaves the sheet")
            t = by_id.get(p["id"])
            if t is None:
                errors.append(f"sheet {si + 1}: unknown part {p['id']}")
            else:
                upright = abs(p["w"] - t["w"]) < eps and abs(p["h"] - t["h"]) < eps
                turned = t["rotate"] and abs(p["w"] - t["h"]) < eps and abs(p["h"] - t["w"]) < eps
                if not upright and not turned:
                    size_mismatch += 1
                    errors.append(f"sheet {si + 1}: part {p['id']} has the wrong size")
            for b in range(a + 1, len(pl)):
                q = pl[b]
                separated = (
                    p["x"] + p["w"] + kerf <= q["x"] + eps or q["x"] + q["w"] + kerf <= p["x"] + eps
                    or p["y"] + p["h"] + kerf <= q["y"] + eps or q["y"] + q["h"] + kerf <= p["y"] + eps
                )
                if not separated:
                    overlaps += 1
                    errors.append(f"sheet {si + 1}: parts {p['id']} and {q['id']} overlap or violate the kerf")
        if problem["cut_mode"] == "guillotine" and not is_guillotine_layout(pl):
            non_guillotine += 1
            errors.append(f"sheet {si + 1}: layout cannot be cut with edge-to-edge (guillotine) cuts")
    missing = 0
    extra = 0
    for t in types:
        got = produced.get(t["id"], 0)
        if got < t["qty"]:
            missing += t["qty"] - got
        if got > t["qty"]:
            extra += got - t["qty"]
    if missing:
        errors.append(f"{missing} part(s) missing")
    if extra:
        errors.append(f"{extra} surplus part(s)")
    return {
        "ok": len(errors) == 0, "errors": errors[:20], "overlaps": overlaps, "out_of_bounds": out_of_bounds,
        "size_mismatch": size_mismatch, "non_guillotine": non_guillotine, "missing": missing, "extra": extra,
        "cut_mode": problem["cut_mode"],
    }


# ------------------------------------------------------------------- pipeline


def _solve_qubo_with(solver: str, ising: Any, seed: int, sb: Optional[Mapping[str, Any]],
                     sa: Optional[Mapping[str, Any]], tabu: Optional[Mapping[str, Any]]) -> Dict[str, Any]:
    if solver not in ("dsb", "bsb", "sa", "tabu"):
        raise ValueError(f'cutting stock: unknown solver "{solver}"')
    if solver == "sa":
        opts: Dict[str, Any] = {"sweeps": 600, "restarts": 16, "seed": seed}
        opts.update(sa or {})
        return simulated_annealing(ising, **opts)
    if solver == "tabu":
        opts = {"restarts": 8, "seed": seed}
        opts.update(tabu or {})
        return tabu_search(ising, **opts)
    opts = {"mode": "bsb" if solver == "bsb" else "dsb", "steps": 600, "n_trajectories": 64, "seed": seed}
    opts.update(sb or {})
    return simulated_bifurcation(ising, **opts)


def solve_cutting_stock(
    data: Mapping[str, Any],
    solver: str = "dsb",
    seed: int = 1,
    random_runs: int = 40,
    max_patterns: int = 120,
    alpha: float = 1.0,
    lambda_: float = 2.0,
    safeguard: bool = True,
    decode_top: int = 8,
    sb: Optional[Mapping[str, Any]] = None,
    sa: Optional[Mapping[str, Any]] = None,
    tabu: Optional[Mapping[str, Any]] = None,
) -> Dict[str, Any]:
    """Full compiler entry point.

    data: {"sheet": {"w", "h"}, "kerf", "cut_mode": "guillotine" | "free",
           "parts": [{"id", "label", "w", "h", "qty", "rotate"}]}
    safeguard: never return a plan worse than the best constructive heuristic;
    the `source` field of the optimized plan reports which one won.
    """
    t0 = now()
    problem = normalise_input(data)

    t_base = now()
    baseline = make_plan(pack_shelf_ffd(problem), problem, "ffd-shelf")
    baseline["elapsed_ms"] = now() - t_base

    t_pool = now()
    runs = run_heuristics(problem, random_runs=random_runs, seed=seed + 10)
    pool = build_pattern_pool(problem, runs, max_patterns=max_patterns)
    best_run = pool["ranked"][0]
    best_heuristic = make_plan(best_run["sheets"], problem, best_run["name"])
    families = best_by_family(problem, runs)
    pool_ms = now() - t_pool

    t_qubo = now()
    patterns = pool["patterns"]
    qubo = build_cover_qubo(problem, patterns, alpha=alpha, lambda_=lambda_)
    ising = qubo_to_ising(qubo)
    result = _solve_qubo_with(solver, ising, seed, sb, sa, tabu)
    candidates: List[Sequence[int]] = []
    if result.get("trajectory_spins"):
        energies = result["trajectory_energies"]
        order = sorted(range(len(energies)), key=lambda a: energies[a])
        seen = set()
        for idx in order:
            key = tuple(result["trajectory_spins"][idx])
            if key in seen:
                continue
            seen.add(key)
            candidates.append(result["trajectory_spins"][idx])
            if len(candidates) >= decode_top:
                break
    else:
        candidates.append(result["spins"])
    best_decoded: Optional[Dict[str, Any]] = None
    for spins in candidates:
        x = spins_to_bits(spins)
        decoded = decode_selection(problem, patterns, x, seed=seed + 20)
        decoded["energy"] = qubo_energy(qubo, x)
        if (
            best_decoded is None
            or len(decoded["sheets"]) < len(best_decoded["sheets"])
            or (len(decoded["sheets"]) == len(best_decoded["sheets"]) and decoded["energy"] < best_decoded["energy"])
        ):
            best_decoded = decoded
    assert best_decoded is not None
    qubo_ms = now() - t_qubo
    qubo_plan = make_plan(best_decoded["sheets"], problem, f"qubo-{solver}")

    optimized = qubo_plan
    source = "qubo"
    if safeguard and best_heuristic["sheet_count"] < qubo_plan["sheet_count"]:
        optimized = best_heuristic
        source = "heuristic"
    optimized = dict(optimized)
    optimized["source"] = source
    lower_bound = max(1, math.ceil(problem["part_area"] / problem["sheet_area"] - 1e-9))
    return {
        "problem": {
            "sheet": problem["sheet"],
            "kerf": problem["kerf"],
            "cut_mode": problem["cut_mode"],
            "part_types": len(problem["types"]),
            "part_count": sum(problem["demand"]),
            "part_area": problem["part_area"],
            "lower_bound_sheets": lower_bound,
        },
        "baseline": baseline,
        "optimized": optimized,
        "qubo_plan": qubo_plan,
        "best_heuristic": best_heuristic,
        "families": families,
        "qubo": {
            "solver": solver,
            "variables": len(patterns),
            "unique_patterns": pool["unique_patterns"],
            "heuristic_runs": len(runs),
            "energy": best_decoded["energy"],
            "solver_energy": result["energy"],
            "selected": best_decoded["selected"],
            "dropped": best_decoded["dropped"],
            "repaired_parts": best_decoded["repaired_parts"],
            "exact_cover": best_decoded["exact_cover"],
            "solver_ms": result["elapsed_ms"],
        },
        "validation": {
            "baseline": validate_plan(problem, baseline),
            "optimized": validate_plan(problem, optimized),
        },
        "sheets_saved": baseline["sheet_count"] - optimized["sheet_count"],
        "waste_reduction_pts": baseline["waste_pct"] - optimized["waste_pct"],
        "timing": {"pool_ms": pool_ms, "qubo_ms": qubo_ms, "total_ms": now() - t0},
    }


def cutting_savings(result: Mapping[str, Any], sheet_price: float = 0.0, jobs_per_month: float = 1.0,
                    usd_try: float = 1.0) -> Dict[str, float]:
    """Material economics: sheet_price in TRY, usd_try is the exchange rate for the USD figure."""
    saved = result["baseline"]["sheet_count"] - result["optimized"]["sheet_count"]
    monthly_sheets = saved * jobs_per_month
    monthly_try = monthly_sheets * sheet_price
    return {
        "sheets_saved_per_job": saved,
        "sheets_saved_per_month": monthly_sheets,
        "monthly_try": monthly_try,
        "monthly_usd": monthly_try / usd_try if usd_try > 0 else 0.0,
        "yearly_try": monthly_try * 12,
        "yearly_usd": (monthly_try * 12) / usd_try if usd_try > 0 else 0.0,
        "baseline_waste_pct": result["baseline"]["waste_pct"],
        "optimized_waste_pct": result["optimized"]["waste_pct"],
    }


# -------------------------------------------------------------------- presets


def _part(pid: str, label: str, label_en: str, w: int, h: int, qty: int, rotate: bool) -> Dict[str, Any]:
    return {"id": pid, "label": label, "label_en": label_en, "w": w, "h": h, "qty": qty, "rotate": rotate}


CUTTING_PRESETS: Dict[str, Dict[str, Any]] = {
    "metal_cabinet": {
        "key": "metal_cabinet",
        "sheet": {"w": 2500, "h": 1250},
        "kerf": 3,
        "cut_mode": "free",
        "sheet_price": 2950,
        "parts": [
            _part("A", "Yan panel", "Side panel", 1180, 560, 8, True),
            _part("B", "Arka panel", "Back panel", 1180, 780, 4, True),
            _part("C", "Kapak", "Door", 1120, 395, 8, True),
            _part("D", "Üst-alt tabla", "Top-bottom plate", 780, 560, 8, True),
            _part("E", "Raf", "Shelf", 740, 520, 12, True),
            _part("F", "Montaj plakası", "Mounting plate", 620, 420, 6, True),
            _part("G", "Takviye şeridi", "Stiffener strip", 1100, 120, 10, True),
            _part("H", "Menteşe sacı", "Hinge plate", 300, 180, 12, True),
        ],
    },
    "furniture_mdf": {
        "key": "furniture_mdf",
        "sheet": {"w": 2800, "h": 2100},
        "kerf": 4,
        "cut_mode": "guillotine",
        "sheet_price": 1850,
        "parts": [
            _part("G1", "Gövde yan", "Carcass side", 2000, 580, 6, False),
            _part("G2", "Gövde üst-alt", "Carcass top-bottom", 864, 580, 6, False),
            _part("R1", "Raf", "Shelf", 862, 540, 14, False),
            _part("K1", "Kapak", "Door", 1996, 446, 6, False),
            _part("C1", "Çekmece ön", "Drawer front", 446, 196, 12, False),
            _part("C2", "Çekmece yan", "Drawer side", 500, 150, 24, True),
            _part("B1", "Baza", "Plinth", 864, 100, 6, True),
        ],
    },
    "glass_facade": {
        "key": "glass_facade",
        "sheet": {"w": 3210, "h": 2250},
        "kerf": 0,
        "cut_mode": "guillotine",
        "sheet_price": 4200,
        "parts": [
            _part("P1", "Vitrin camı", "Shopfront pane", 1450, 1050, 7, True),
            _part("P2", "Kapı camı", "Door pane", 2050, 850, 5, True),
            _part("P3", "Üst vasistas", "Transom pane", 1200, 450, 10, True),
            _part("P4", "Yan sabit cam", "Fixed sidelight", 1600, 620, 8, True),
            _part("P5", "Korkuluk camı", "Balustrade pane", 1000, 900, 9, True),
            _part("P6", "Ara bölme", "Partition pane", 700, 380, 12, True),
        ],
    },
}

__all__ = (
    "CUT_MODES", "normalise_input", "make_plan", "pack_shelf_ffd", "pack_guillotine", "pack_staged",
    "pack_max_rects", "split_max_rects", "is_guillotine_layout", "repack_tail", "run_heuristics",
    "best_by_family", "build_pattern_pool", "build_cover_qubo", "decode_selection", "validate_plan",
    "solve_cutting_stock", "cutting_savings", "CUTTING_PRESETS", "ORDERINGS", "FIT_RULES", "SPLIT_RULES",
    "MAXRECT_RULES",
)

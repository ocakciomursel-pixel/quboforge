# SPDX-License-Identifier: Apache-2.0
"""Capacitated vehicle routing compiler (cluster-first, route-second).

Assignment QUBO over x_{i,k} = 1 if customer i is served by vehicle k:

    H = A * sum_i (sum_k x_ik - 1)^2                        one vehicle per customer
      + B * sum_k ((sum_i q_i x_ik [+ slack_k] - T) / C)^2  capacity term
      + D * sum_k sum_{i<j} d_ij x_ik x_jk                  compact clusters

capacity_mode "balance" (default): T = total demand / K, no slack variables
(soft load-balancing surrogate; exact feasibility is enforced when decoding).
capacity_mode "slack": T = C with binary slack bits per vehicle.

After solving, every customer gets exactly one vehicle, capacity violations are
repaired by cheapest moves and each cluster is routed by nearest neighbour + 2-opt.

Distances (v0.3.0), mirroring src/compilers/cvrp.mjs: plane coordinates
``{x, y}`` (km, Euclidean), geographic coordinates ``{lat, lng}`` (great-circle
km, optionally times ``road_factor``) or an explicit, possibly asymmetric
``distance_matrix`` ((n+1) x (n+1) km, depot first) with an optional
``duration_matrix`` in minutes. The QUBO uses (d_ij + d_ji) / 2; 2-opt uses the
exact directed length change, so it never lengthens a route.

Traffic-aware routing (v0.3.1), mirroring the JavaScript options:
``optimize_by`` "distance" | "duration" | "cost" selects the weight matrix W of the
QUBO, the clustering, the tours and 2-opt (km, minutes in traffic, or
km * fuel_cost_per_km + min * driver_cost_per_min TL); ``traffic_profile``
("free_flow", "morning_rush", "midday", "evening_rush", "night") applies the
directed corridor model of :mod:`quboforge.compilers.traffic` to the free-flow
durations (skipped when ``traffic_source == "google-live"``). Every plan reports
distance, duration_min, free_flow_min, traffic_delay_min and estimated_cost_tl;
the classical baseline is the traffic-blind nearest neighbour on km.
"""

from __future__ import annotations

import math
from typing import Any, Dict, List, Mapping, Optional, Sequence

from ..baselines import simulated_annealing
from ..qubo_ising import create_qubo, qubo_energy, qubo_to_ising, spins_to_bits
from ..rng import make_rng, now
from ..sb import simulated_bifurcation
from .traffic import (
    DEFAULT_DRIVER_COST_PER_MIN,
    DEFAULT_FUEL_COST_PER_KM,
    TRAFFIC_PROFILES,
    apply_traffic_profile,
    congestion_level,
    read_optimize_by,
    read_traffic_profile,
)

Instance = Dict[str, Any]

EARTH_RADIUS_KM = 6371.0088
TR_ROAD_FACTOR = 1.28
ESTIMATE_SPEED_KMH = 40.0


def haversine_km(a: Mapping[str, Any], b: Mapping[str, Any]) -> float:
    """Great-circle distance in km between two {lat, lng} points."""
    rad = math.pi / 180.0
    d_lat = (float(b["lat"]) - float(a["lat"])) * rad
    d_lng = (float(b["lng"]) - float(a["lng"])) * rad
    s = math.sin(d_lat / 2) ** 2 + math.cos(float(a["lat"]) * rad) * math.cos(float(b["lat"]) * rad) * math.sin(d_lng / 2) ** 2
    return 2 * EARTH_RADIUS_KM * math.asin(min(1.0, math.sqrt(s)))


def _present(v: Any) -> bool:
    return v is not None and v != ""


def _read_point(p: Mapping[str, Any], what: str) -> Dict[str, Any]:
    if not isinstance(p, Mapping):
        raise ValueError(f"cvrp: {what} is not an object")
    out: Dict[str, Any] = {}
    lat = p.get("lat") if _present(p.get("lat")) else p.get("latitude")
    lng = p.get("lng") if _present(p.get("lng")) else (p.get("lon") if _present(p.get("lon")) else p.get("longitude"))
    if _present(lat) and _present(lng):
        out["lat"] = float(lat)
        out["lng"] = float(lng)
        if not (abs(out["lat"]) <= 90 and abs(out["lng"]) <= 180):
            raise ValueError(f"cvrp: {what} has an invalid latitude/longitude")
    if _present(p.get("x")) and _present(p.get("y")):
        out["x"] = float(p["x"])
        out["y"] = float(p["y"])
    return out


def _read_matrix(raw: Any, m: int, name: str) -> Optional[List[float]]:
    if raw is None:
        return None
    if not isinstance(raw, Sequence) or len(raw) != m:
        raise ValueError(f"cvrp: {name} must be a {m} x {m} matrix (depot first, then the customers)")
    out = [0.0] * (m * m)
    for a in range(m):
        row = raw[a]
        if not isinstance(row, Sequence) or len(row) != m:
            raise ValueError(f"cvrp: {name} row {a} must have {m} entries")
        for b in range(m):
            v = float(row[b])
            if not math.isfinite(v) or v < 0:
                raise ValueError(f"cvrp: {name}[{a}][{b}] must be a finite, non-negative number")
            out[a * m + b] = 0.0 if a == b else v
    return out


def _finite_xy(p: Mapping[str, Any]) -> bool:
    return isinstance(p.get("x"), float) and math.isfinite(p["x"]) and isinstance(p.get("y"), float) and math.isfinite(p["y"])


def _pick(options: Optional[Mapping[str, Any]], data: Mapping[str, Any], snake: str, camel: str) -> Any:
    for src in (options or {}, data):
        for k in (snake, camel):
            v = src.get(k)
            if _present(v):
                return v
    return None


def _read_cost(raw: Any, fallback: float, name: str) -> float:
    if not _present(raw):
        return fallback
    v = float(raw)
    if not (math.isfinite(v) and v >= 0):
        raise ValueError(f"cvrp: {name} must be a finite, non-negative number")
    return v


def _is_symmetric(mat: Sequence[float], m: int) -> bool:
    return all(abs(mat[a * m + b] - mat[b * m + a]) <= 1e-9 for a in range(m) for b in range(a + 1, m))


def normalise_instance(data: Mapping[str, Any], options: Optional[Mapping[str, Any]] = None) -> Instance:
    if not isinstance(data, Mapping) or "depot" not in data or "customers" not in data:
        raise ValueError("cvrp: expected {depot, customers, vehicles, capacity}")
    optimize_by = read_optimize_by(_pick(options, data, "optimize_by", "optimizeBy"))
    fuel_cost = _read_cost(_pick(options, data, "fuel_cost_per_km", "fuelCostPerKm"), DEFAULT_FUEL_COST_PER_KM, "fuel_cost_per_km")
    driver_cost = _read_cost(_pick(options, data, "driver_cost_per_min", "driverCostPerMin"), DEFAULT_DRIVER_COST_PER_MIN, "driver_cost_per_min")
    traffic_profile = read_traffic_profile(_pick(options, data, "traffic_profile", "trafficProfile"))
    live = (data.get("traffic_source") or data.get("trafficSource")) == "google-live"
    depot = _read_point(data["depot"], "depot")
    if _present(data["depot"].get("label")):
        depot["label"] = str(data["depot"]["label"])
    customers: List[Dict[str, Any]] = []
    for i, c in enumerate(data["customers"]):
        cid = c.get("id")
        item: Dict[str, Any] = {"id": i + 1 if cid is None else cid}
        item.update(_read_point(c, f"customer {i + 1}"))
        item["demand"] = float(c["demand"])
        if _present(c.get("label")):
            item["label"] = str(c["label"])
        if _present(c.get("address")):
            item["address"] = str(c["address"])
        customers.append(item)
    vehicles = int(math.floor(float(data["vehicles"])))
    capacity = float(data["capacity"])
    if not vehicles >= 1:
        raise ValueError("cvrp: at least one vehicle is required")
    if not capacity > 0:
        raise ValueError("cvrp: capacity must be positive")
    if not customers:
        raise ValueError("cvrp: no customers")
    n = len(customers)
    m = n + 1
    # Node 0 is the depot; customer i is node i + 1.
    pts = [depot] + customers
    given = _read_matrix(data.get("distance_matrix", data.get("distanceMatrix")), m, "distance_matrix")
    duration = _read_matrix(data.get("duration_matrix", data.get("durationMatrix")), m, "duration_matrix")
    geo = all("lat" in p and "lng" in p for p in pts)
    plane = all(_finite_xy(p) for p in pts)
    rf_raw = data.get("road_factor", data.get("roadFactor"))
    road_factor = float(rf_raw) if _present(rf_raw) else 1.0
    if not road_factor > 0:
        raise ValueError("cvrp: road_factor must be positive")
    total = 0.0
    for c in customers:
        if not c["demand"] >= 0 or (given is None and not geo and not _finite_xy(c)):
            raise ValueError("cvrp: malformed customer")
        if c["demand"] > capacity:
            raise ValueError(f"cvrp: customer {c['id']} demand exceeds the vehicle capacity")
        total += c["demand"]
    if given is None and not geo and not plane:
        raise ValueError("cvrp: malformed depot")
    if geo:
        kx = 111.32 * math.cos(depot["lat"] * math.pi / 180.0)
        for p in pts:
            if not _finite_xy(p):
                p["x"] = (p["lng"] - depot["lng"]) * kx
                p["y"] = (p["lat"] - depot["lat"]) * 110.574
    else:
        for p in pts:
            if not _finite_xy(p):
                p["x"] = 0.0
                p["y"] = 0.0
    if given is not None:
        dist = given
        metric = "matrix"
    else:
        dist = [0.0] * (m * m)
        metric = "haversine" if geo else "euclidean"
        for a in range(m):
            for b in range(m):
                if geo:
                    dist[a * m + b] = haversine_km(pts[a], pts[b]) * road_factor
                else:
                    dist[a * m + b] = math.hypot(pts[a]["x"] - pts[b]["x"], pts[a]["y"] - pts[b]["y"])
    symmetric = _is_symmetric(dist, m)

    # Free-flow durations (given, static part of a live answer, or estimated) and traffic.
    static = _read_matrix(data.get("static_duration_matrix", data.get("staticDurationMatrix")), m, "static_duration_matrix")
    duration_source = "matrix"
    free_flow = static if (live and static is not None) else duration
    if free_flow is None:
        duration_source = "estimate"
        free_flow = [60.0 * v / ESTIMATE_SPEED_KMH for v in dist]
    if live and duration is not None:
        traffic = duration
        traffic_source = "google-live"
    elif traffic_profile == "free_flow":
        traffic = free_flow
        traffic_source = "none"
    else:
        traffic = apply_traffic_profile(free_flow, pts, traffic_profile)["duration_matrix"]
        traffic_source = "corridor-model"
    if optimize_by == "duration":
        weight = traffic
    elif optimize_by == "cost":
        weight = [dist[k] * fuel_cost + traffic[k] * driver_cost for k in range(m * m)]
    else:
        weight = dist
    return {
        "depot": depot, "customers": customers, "vehicles": vehicles, "capacity": capacity,
        "total_demand": total, "n": n, "dist": dist, "m": m, "metric": metric, "geo": geo,
        "symmetric": symmetric, "duration": traffic, "free_flow": free_flow,
        "has_durations": duration is not None, "duration_source": duration_source,
        "road_factor": road_factor, "optimize_by": optimize_by, "traffic_profile": traffic_profile,
        "traffic_source": traffic_source, "fuel_cost_per_km": fuel_cost, "driver_cost_per_min": driver_cost,
        "weight": weight, "weight_symmetric": symmetric if weight is dist else _is_symmetric(weight, m),
    }


def _as_instance(data: Mapping[str, Any]) -> Instance:
    return data if "dist" in data else normalise_instance(data)  # type: ignore[return-value]


def _d(inst: Instance, a: int, b: int) -> float:
    return inst["dist"][a * inst["m"] + b]


def _weights(inst: Instance) -> Sequence[float]:
    w = inst.get("weight")
    return inst["dist"] if w is None else w


def _w(inst: Instance, a: int, b: int) -> float:
    """Objective weight of the leg a -> b (km, minutes or TL)."""
    return _weights(inst)[a * inst["m"] + b]


def _w_symmetric(inst: Instance) -> bool:
    w = inst.get("weight")
    if w is not None and w is not inst["dist"]:
        return bool(inst.get("weight_symmetric", True))
    return bool(inst.get("symmetric", True))


def _s(inst: Instance, a: int, b: int) -> float:
    """Symmetrised weight for the QUBO and the clustering (exactly w_ab when symmetric)."""
    if _w_symmetric(inst):
        return _w(inst, a, b)
    return 0.5 * (_w(inst, a, b) + _w(inst, b, a))


def _sum_over(mat: Sequence[float], m: int, route: Sequence[int]) -> float:
    if not route:
        return 0.0
    t = mat[route[0] + 1]
    for k in range(1, len(route)):
        t += mat[(route[k - 1] + 1) * m + route[k] + 1]
    return t + mat[(route[-1] + 1) * m]


def route_length(inst: Instance, route: Sequence[int]) -> float:
    """Directed length of a route in km."""
    return _sum_over(inst["dist"], inst["m"], route)


def route_cost(inst: Instance, route: Sequence[int]) -> float:
    """Directed objective value of a route (km, minutes or TL by optimize_by)."""
    return _sum_over(_weights(inst), inst["m"], route)


def route_duration(inst: Instance, route: Sequence[int]) -> Optional[float]:
    """Driving time in minutes (in traffic), or None without durations."""
    dur = inst.get("duration")
    if dur is None:
        return None
    return _sum_over(dur, inst["m"], route)


def route_free_flow_duration(inst: Instance, route: Sequence[int]) -> Optional[float]:
    mat = inst.get("free_flow") or inst.get("duration")
    if mat is None:
        return None
    return _sum_over(mat, inst["m"], route)


def _cost_of(inst: Instance, km: float, minutes: float) -> float:
    return km * inst.get("fuel_cost_per_km", DEFAULT_FUEL_COST_PER_KM) + minutes * inst.get("driver_cost_per_min", DEFAULT_DRIVER_COST_PER_MIN)


def _route_legs(inst: Instance, route: Sequence[int]) -> List[Dict[str, Any]]:
    nodes = [0] + [i + 1 for i in route] + [0]
    dur = inst.get("duration")
    free = inst.get("free_flow") or dur
    legs = []
    for k in range(1, len(nodes)):
        at = nodes[k - 1] * inst["m"] + nodes[k]
        leg: Dict[str, Any] = {"km": inst["dist"][at]}
        if dur is not None:
            leg["min"] = dur[at]
            leg["free_min"] = free[at]
            leg["delay_min"] = dur[at] - free[at]
            leg["congestion"] = congestion_level(dur[at] / free[at]) if free[at] > 0 else "free"
        legs.append(leg)
    return legs


def _summarise(inst: Instance, routes: Sequence[Sequence[int]], method: str, **extra: Any) -> Dict[str, Any]:
    details = []
    has_dur = inst.get("duration") is not None
    for r in routes:
        if not r:
            continue
        item: Dict[str, Any] = {
            "stops": [inst["customers"][i]["id"] for i in r],
            "indices": list(r),
            "load": sum(inst["customers"][i]["demand"] for i in r),
            "distance": route_length(inst, r),
        }
        if has_dur:
            item["duration_min"] = route_duration(inst, r)
            item["free_flow_min"] = route_free_flow_duration(inst, r)
            item["traffic_delay_min"] = item["duration_min"] - item["free_flow_min"]
            item["estimated_cost_tl"] = _cost_of(inst, item["distance"], item["duration_min"])
        if inst.get("geo") or has_dur or inst.get("metric") == "matrix":
            item["legs"] = _route_legs(inst, r)
        details.append(item)
    out: Dict[str, Any] = {
        "method": method,
        "routes": details,
        "vehicles_used": len(details),
        "distance": sum(r["distance"] for r in details),
        "max_load": max((r["load"] for r in details), default=0.0),
    }
    out.update(extra)
    if has_dur:
        out["duration_min"] = sum(r["duration_min"] for r in details)
        out["free_flow_min"] = sum(r["free_flow_min"] for r in details)
        out["traffic_delay_min"] = out["duration_min"] - out["free_flow_min"]
        out["estimated_cost_tl"] = _cost_of(inst, out["distance"], out["duration_min"])
        out["congested_legs"] = sum(1 for r in details for leg in r["legs"] if leg["congestion"] == "heavy")
    out["objective_value"] = sum(route_cost(inst, r) for r in routes if r)
    return out


# -------------------------------------------------------------- route tools


def nearest_neighbour_tour(inst: Instance, members: Sequence[int]) -> List[int]:
    """Nearest-neighbour tour of a cluster on the objective weights."""
    left = list(members)
    route: List[int] = []
    cur = 0
    while left:
        best = -1
        best_d = math.inf
        for i in left:
            d = _w(inst, cur, i + 1)
            if d < best_d:
                best_d = d
                best = i
        route.append(best)
        left.remove(best)
        cur = best + 1
    return route


def _two_opt_on(inst: Instance, route: Sequence[int], mat: Sequence[float], symmetric: bool) -> List[int]:
    m = inst["m"]
    r = list(route)
    length = len(r)
    asym = not symmetric
    if length < (2 if asym else 3):
        return r

    def x(a: int, b: int) -> float:
        return mat[a * m + b]

    def node(k: int) -> int:
        return 0 if (k < 0 or k >= length) else r[k] + 1

    improved = True
    while improved:
        improved = False
        for i in range(length - 1):
            for j in range(i + 1, length):
                a = node(i - 1)
                b = node(i)
                c = node(j)
                d = node(j + 1)
                delta = x(a, c) + x(b, d) - x(a, b) - x(c, d)
                if asym:
                    for k in range(i, j):
                        delta += x(r[k + 1] + 1, r[k] + 1) - x(r[k] + 1, r[k + 1] + 1)
                if delta < -1e-9:
                    r[i:j + 1] = r[i:j + 1][::-1]
                    improved = True
    if asym and _sum_over(mat, m, r) > _sum_over(mat, m, route):
        return list(route)
    return r


def two_opt(inst: Instance, route: Sequence[int]) -> List[int]:
    """2-opt with the depot fixed at both ends on the objective weights.

    On an asymmetric matrix the edges inside a reversed segment change direction;
    that change is part of the move delta, so a move is only taken when the true
    directed route weight drops.
    """
    return _two_opt_on(inst, route, _weights(inst), _w_symmetric(inst))


# ------------------------------------------------------------------ baseline


def nearest_neighbour_cvrp(inst: Instance, by_distance: bool = False) -> List[List[int]]:
    """Classical nearest-neighbour CVRP: drive to the closest unserved customer that fits.

    by_distance: on km whatever the objective (the traffic-blind baseline).
    """
    left = list(range(inst["n"]))
    routes: List[List[int]] = []
    cap = inst["capacity"]
    near = _d if by_distance else _w
    while left:
        route: List[int] = []
        load = 0.0
        cur = 0
        while True:
            best = -1
            best_d = math.inf
            for i in left:
                if load + inst["customers"][i]["demand"] > cap + 1e-9:
                    continue
                d = near(inst, cur, i + 1)
                if d < best_d:
                    best_d = d
                    best = i
            if best < 0:
                break
            route.append(best)
            left.remove(best)
            load += inst["customers"][best]["demand"]
            cur = best + 1
        routes.append(route)
    return routes


# ----------------------------------------------------------------------- QUBO


def build_cvrp_qubo(
    inst: Instance,
    capacity_mode: str = "balance",
    distance_weight: float = 1.0,
    assign_penalty: Optional[float] = None,
    capacity_penalty: Optional[float] = None,
) -> Dict[str, Any]:
    n, K, C = inst["n"], inst["vehicles"], inst["capacity"]
    mean_d = 0.0
    pairs = 0
    for i in range(n):
        for j in range(i + 1, n):
            mean_d += _s(inst, i + 1, j + 1)
            pairs += 1
    mean_d = mean_d / pairs if pairs else 1.0
    if not mean_d > 0:
        mean_d = 1.0
    per_cluster = n / K
    w_dist = distance_weight
    # The largest normalised distance is below ~2.8 (diagonal / mean), so leaving a
    # customer unassigned can never pay for itself with A = 3 * (customers per vehicle).
    A = 3.0 * w_dist * per_cluster if assign_penalty is None else assign_penalty
    B = 2.0 * w_dist * per_cluster * K if capacity_penalty is None else capacity_penalty
    slack_bits = max(1, math.ceil(math.log2(C + 1))) if capacity_mode == "slack" else 0
    size = n * K + K * slack_bits
    qubo = create_qubo(size, 0.0)
    Q = qubo.Q

    def add(a: int, b: int, w: float) -> None:
        if a == b:
            Q[a * size + a] += w
        else:
            Q[a * size + b] += 0.5 * w
            Q[b * size + a] += 0.5 * w

    # A * (sum_k x_ik - 1)^2 = A * (-sum_k x_ik + 2 sum_{k<l} x_ik x_il + 1)
    for i in range(n):
        for k in range(K):
            add(i * K + k, i * K + k, -A)
            for l in range(k + 1, K):
                add(i * K + k, i * K + l, 2 * A)
        qubo.offset += A
    # B * ((sum_t coef_t z_t - T) / C)^2
    target = C if capacity_mode == "slack" else inst["total_demand"] / K
    scale = B / (C * C)
    for k in range(K):
        terms = [(i * K + k, inst["customers"][i]["demand"]) for i in range(n)]
        for b in range(slack_bits):
            terms.append((n * K + k * slack_bits + b, float(2 ** b)))
        for a in range(len(terms)):
            va, ca = terms[a]
            add(va, va, scale * (ca * ca - 2 * target * ca))
            for b in range(a + 1, len(terms)):
                add(va, terms[b][0], scale * 2 * ca * terms[b][1])
        qubo.offset += scale * target * target
    # D * sum_k sum_{i<j} (d_ij / mean d) x_ik x_jk
    for i in range(n):
        for j in range(i + 1, n):
            w = (w_dist * _s(inst, i + 1, j + 1)) / mean_d
            for k in range(K):
                add(i * K + k, j * K + k, w)
    return {
        "qubo": qubo, "variables": size, "slack_bits": slack_bits,
        "penalties": {"A": A, "B": B, "distance_weight": w_dist}, "mode": capacity_mode,
    }


# --------------------------------------------------------------------- decode


def _centroid_cost(inst: Instance, members: Sequence[int], i: int) -> float:
    """Mean distance from customer i to the members of a cluster (depot if empty)."""
    if not members:
        return _s(inst, 0, i + 1)
    return sum(_s(inst, i + 1, j + 1) for j in members) / len(members)


def decode_assignment(inst: Instance, x: Sequence[int]) -> Dict[str, Any]:
    """Turn a bit vector into a feasible assignment (one vehicle per customer, capacity kept)."""
    n, K, C = inst["n"], inst["vehicles"], inst["capacity"]
    cust = inst["customers"]
    clusters: List[List[int]] = [[] for _ in range(K)]
    loads = [0.0] * K
    pending: List[Any] = []
    conflicts = 0
    for i in range(n):
        on = [k for k in range(K) if x[i * K + k]]
        if len(on) == 1:
            clusters[on[0]].append(i)
            loads[on[0]] += cust[i]["demand"]
        else:
            conflicts += 1
            pending.append((i, on if on else None))
    for i, options in pending:
        q = cust[i]["demand"]
        best = -1
        best_cost = math.inf
        for pool in (options, None):
            candidates = pool if pool else list(range(K))
            for k in candidates:
                if loads[k] + q > C + 1e-9:
                    continue
                cost = _centroid_cost(inst, clusters[k], i)
                if cost < best_cost:
                    best_cost = cost
                    best = k
            if best >= 0:
                break
        if best < 0:
            # No vehicle has room right now: park on the least loaded one, repaired below.
            best = 0
            for k in range(1, K):
                if loads[k] < loads[best]:
                    best = k
        clusters[best].append(i)
        loads[best] += q
    # Capacity repair: move the cheapest customer out of an overloaded vehicle.
    moves = 0
    for _guard in range(4 * n):
        over = -1
        for k in range(K):
            if loads[k] > C + 1e-9 and (over < 0 or loads[k] > loads[over]):
                over = k
        if over < 0:
            break
        best_move: Optional[Dict[str, Any]] = None
        for i in clusters[over]:
            q = cust[i]["demand"]
            own = _centroid_cost(inst, [j for j in clusters[over] if j != i], i)
            for k in range(K):
                if k == over or loads[k] + q > C + 1e-9:
                    continue
                cost = _centroid_cost(inst, clusters[k], i) - own
                if best_move is None or cost < best_move["cost"]:
                    best_move = {"i": i, "k": k, "cost": cost}
        if best_move is None:
            break
        clusters[over] = [j for j in clusters[over] if j != best_move["i"]]
        clusters[best_move["k"]].append(best_move["i"])
        q = cust[best_move["i"]]["demand"]
        loads[over] -= q
        loads[best_move["k"]] += q
        moves += 1
    # Last resort (bin-packing dead end): spill the overflow to an extra vehicle.
    extra_vehicles = 0
    for k in range(K):
        while loads[k] > C + 1e-9:
            i = clusters[k].pop()
            q = cust[i]["demand"]
            loads[k] -= q
            spill = -1
            for e in range(K, len(clusters)):
                load = sum(cust[j]["demand"] for j in clusters[e])
                if load + q <= C + 1e-9:
                    spill = e
                    break
            if spill < 0:
                clusters.append([])
                spill = len(clusters) - 1
                extra_vehicles += 1
            clusters[spill].append(i)
    return {"clusters": clusters, "conflicts": conflicts, "moves": moves, "extra_vehicles": extra_vehicles}


# ----------------------------------------------------------------- validation


def validate_cvrp(data: Mapping[str, Any], solution: Mapping[str, Any]) -> Dict[str, Any]:
    inst = _as_instance(data)
    errors: List[str] = []
    visits = [0] * inst["n"]
    capacity_violations = 0
    for r in solution["routes"]:
        load = 0.0
        valid = True
        for i in r["indices"]:
            if not (0 <= i < inst["n"]):
                errors.append(f"unknown customer index {i}")
                valid = False
                continue
            visits[i] += 1
            load += inst["customers"][i]["demand"]
        if load > inst["capacity"] + 1e-9:
            capacity_violations += 1
            errors.append(f"route load {load} exceeds capacity {inst['capacity']}")
        if valid and abs(route_length(inst, r["indices"]) - r["distance"]) > 1e-6:
            errors.append("route distance mismatch")
    missing = sum(1 for v in visits if v == 0)
    repeated = sum(1 for v in visits if v > 1)
    if missing:
        errors.append(f"{missing} customer(s) not visited")
    if repeated:
        errors.append(f"{repeated} customer(s) visited more than once")
    return {
        "ok": len(errors) == 0, "errors": errors[:20], "missing": missing, "repeated": repeated,
        "capacity_violations": capacity_violations,
    }


# ------------------------------------------------------------------- pipeline


def solve_cvrp(
    data: Mapping[str, Any],
    solver: str = "dsb",
    seed: int = 1,
    capacity_mode: str = "balance",
    distance_weight: float = 1.0,
    assign_penalty: Optional[float] = None,
    capacity_penalty: Optional[float] = None,
    decode_top: int = 16,
    sb: Optional[Mapping[str, Any]] = None,
    sa: Optional[Mapping[str, Any]] = None,
    optimize_by: Optional[str] = None,
    traffic_profile: Optional[str] = None,
    fuel_cost_per_km: Optional[float] = None,
    driver_cost_per_min: Optional[float] = None,
    _reference: bool = False,
) -> Dict[str, Any]:
    t0 = now()
    traffic_options = {
        "optimize_by": optimize_by, "traffic_profile": traffic_profile,
        "fuel_cost_per_km": fuel_cost_per_km, "driver_cost_per_min": driver_cost_per_min,
    }
    inst = normalise_instance(data, traffic_options)

    # Classical baseline: traffic-blind nearest neighbour on km (+ 2-opt on km).
    t_base = now()
    nn_routes = nearest_neighbour_cvrp(inst, by_distance=True)
    baseline = _summarise(inst, nn_routes, "nearest-neighbour", elapsed_ms=now() - t_base)
    baseline_2opt = _summarise(inst, [_two_opt_on(inst, r, inst["dist"], inst["symmetric"]) for r in nn_routes], "nearest-neighbour+2opt")

    t_q = now()
    built = build_cvrp_qubo(inst, capacity_mode=capacity_mode, distance_weight=distance_weight,
                            assign_penalty=assign_penalty, capacity_penalty=capacity_penalty)
    qubo = built["qubo"]
    ising = qubo_to_ising(qubo)
    if solver == "sa":
        opts: Dict[str, Any] = {"sweeps": 600, "restarts": 16, "seed": seed}
        opts.update(sa or {})
        result = simulated_annealing(ising, **opts)
    else:
        opts = {"mode": "bsb" if solver == "bsb" else "dsb", "steps": 800, "n_trajectories": 64, "seed": seed}
        opts.update(sb or {})
        result = simulated_bifurcation(ising, **opts)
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
    best: Optional[Dict[str, Any]] = None

    def consider(routes: List[List[int]], decoded: Dict[str, Any], energy: Any, origin: str) -> None:
        nonlocal best
        value = sum(route_cost(inst, r) for r in routes)
        rank = decoded["extra_vehicles"] * 1e9 + value
        if best is None or rank < best["rank"]:
            best = {"rank": rank, "routes": routes, "decoded": decoded, "energy": energy, "origin": origin}

    for spins in candidates:
        x = spins_to_bits(spins)
        decoded = decode_assignment(inst, x)
        routes = [two_opt(inst, nearest_neighbour_tour(inst, members)) for members in decoded["clusters"]]
        consider(routes, decoded, qubo_energy(qubo, x), "qubo")
    if inst["optimize_by"] != "distance" and not _reference:
        # Never worse on the objective than the distance-optimised or the classical plan.
        ref = solve_cvrp(data, solver=solver, seed=seed, capacity_mode=capacity_mode, distance_weight=distance_weight,
                         assign_penalty=assign_penalty, capacity_penalty=capacity_penalty, decode_top=decode_top,
                         sb=sb, sa=sa, optimize_by="distance", traffic_profile=traffic_profile,
                         fuel_cost_per_km=fuel_cost_per_km, driver_cost_per_min=driver_cost_per_min, _reference=True)
        ref_decoded = {"conflicts": ref["qubo"]["assignment_conflicts"], "moves": ref["qubo"]["capacity_repair_moves"],
                       "extra_vehicles": ref["qubo"]["extra_vehicles"]}
        consider([two_opt(inst, r["indices"]) for r in ref["optimized"]["routes"]], ref_decoded, ref["qubo"]["energy"], "distance-plan")
        nn_extra = max(0, sum(1 for r in nn_routes if r) - inst["vehicles"])
        consider([two_opt(inst, r) for r in nn_routes], {"conflicts": 0, "moves": 0, "extra_vehicles": nn_extra}, None, "classical-plan")
    assert best is not None
    optimized = _summarise(inst, best["routes"], f"qubo-{solver}+2opt", elapsed_ms=now() - t_q)
    saving = baseline["distance"] - optimized["distance"]
    saved_minutes = baseline["duration_min"] - optimized["duration_min"]
    saved_tl = baseline["estimated_cost_tl"] - optimized["estimated_cost_tl"]
    baseline.update({"saved_km": 0.0, "saved_minutes": 0.0, "saved_tl": 0.0})
    optimized.update({"saved_km": saving, "saved_minutes": saved_minutes, "saved_tl": saved_tl})
    unit = {"distance": "km", "duration": "min", "cost": "TL"}[inst["optimize_by"]]
    obj_saved = baseline["objective_value"] - optimized["objective_value"]
    return {
        "instance": {
            "depot": inst["depot"],
            "customers": inst["customers"],
            "vehicles": inst["vehicles"],
            "capacity": inst["capacity"],
            "total_demand": inst["total_demand"],
            "metric": inst["metric"],
            "geo": inst["geo"],
            "symmetric": inst["symmetric"],
            "has_durations": inst["has_durations"],
            "duration_source": inst["duration_source"],
            "optimize_by": inst["optimize_by"],
            "traffic_profile": inst["traffic_profile"],
            "traffic_source": inst["traffic_source"],
            "departure_clock": TRAFFIC_PROFILES[inst["traffic_profile"]]["clock"],
            "fuel_cost_per_km": inst["fuel_cost_per_km"],
            "driver_cost_per_min": inst["driver_cost_per_min"],
        },
        "saved_km": saving,
        "saved_minutes": saved_minutes,
        "saved_tl": saved_tl,
        "objective": {
            "optimize_by": inst["optimize_by"],
            "unit": unit,
            "baseline": baseline["objective_value"],
            "optimized": optimized["objective_value"],
            "saved": obj_saved,
            "improvement_pct": 100.0 * obj_saved / baseline["objective_value"] if baseline["objective_value"] > 0 else 0.0,
        },
        "baseline": baseline,
        "baseline_2opt": baseline_2opt,
        "optimized": optimized,
        "qubo": {
            "solver": solver,
            "variables": built["variables"],
            "slack_bits": built["slack_bits"],
            "capacity_mode": built["mode"],
            "penalties": built["penalties"],
            "energy": best["energy"],
            "solver_energy": result["energy"],
            "assignment_conflicts": best["decoded"]["conflicts"],
            "capacity_repair_moves": best["decoded"]["moves"],
            "extra_vehicles": best["decoded"]["extra_vehicles"],
            "solver_ms": result["elapsed_ms"],
            "plan_origin": best["origin"],
        },
        "validation": {
            "baseline": validate_cvrp(inst, baseline),
            "optimized": validate_cvrp(inst, optimized),
        },
        "distance_saved": saving,
        "improvement_pct": 100.0 * saving / baseline["distance"] if baseline["distance"] > 0 else 0.0,
        "timing": {"total_ms": now() - t0},
    }


def cvrp_savings(result: Mapping[str, Any], liters_per_100km: float = 12.0, fuel_price_try: float = 0.0,
                 working_days_per_year: float = 300.0, usd_try: float = 1.0) -> Dict[str, float]:
    """Fuel economics; distances are kilometres per delivery day."""
    km_per_day = result["baseline"]["distance"] - result["optimized"]["distance"]
    liters_per_day = km_per_day * liters_per_100km / 100.0
    yearly_liters = liters_per_day * working_days_per_year
    yearly_try = yearly_liters * fuel_price_try
    return {
        "km_saved_per_day": km_per_day,
        "fuel_saved_pct": result["improvement_pct"],
        "yearly_km": km_per_day * working_days_per_year,
        "yearly_liters": yearly_liters,
        "yearly_try": yearly_try,
        "yearly_usd": yearly_try / usd_try if usd_try > 0 else 0.0,
    }


def _js_round(v: float) -> int:
    return int(math.floor(v + 0.5))


def random_cvrp_instance(customers: int = 24, vehicles: int = 4, seed: int = 2026, span: float = 60.0,
                         fill: float = 0.82) -> Dict[str, Any]:
    """Seeded synthetic instance: clustered delivery points around a depot (km)."""
    rng = make_rng(seed)
    hub_count = max(3, _js_round(customers / 5))
    hubs = []
    for _ in range(hub_count):
        hx = rng.uniform(0.1, 0.9) * span
        hy = rng.uniform(0.1, 0.9) * span
        hubs.append((hx, hy))
    out: List[Dict[str, Any]] = []
    for i in range(customers):
        clustered = rng.next() < 0.7
        hub = hubs[rng.int(hub_count)]
        x = hub[0] + rng.normal() * span * 0.07 if clustered else rng.uniform(0, span)
        y = hub[1] + rng.normal() * span * 0.07 if clustered else rng.uniform(0, span)
        out.append({
            "id": i + 1,
            "x": _js_round(min(span, max(0.0, x)) * 10) / 10,
            "y": _js_round(min(span, max(0.0, y)) * 10) / 10,
            "demand": 4 + rng.int(15),
        })
    total = sum(c["demand"] for c in out)
    capacity = math.ceil(total / (vehicles * fill))
    return {"depot": {"x": span / 2, "y": span / 2}, "customers": out, "vehicles": vehicles, "capacity": capacity}


def estimate_road_matrix(points: Sequence[Mapping[str, Any]], road_factor: float = TR_ROAD_FACTOR,
                         speed_kmh: float = ESTIMATE_SPEED_KMH) -> Dict[str, Any]:
    """Offline road estimate: great-circle km x road_factor and minutes at speed_kmh."""
    km: List[List[float]] = []
    mins: List[List[float]] = []
    for a in points:
        row_km = []
        row_min = []
        for b in points:
            d = 0.0 if a is b else haversine_km(a, b) * road_factor
            row_km.append(round(d, 3))
            row_min.append(round(60.0 * d / speed_kmh, 2))
        km.append(row_km)
        mins.append(row_min)
    return {"km": km, "min": mins, "provider": "haversine", "road_factor": road_factor, "speed_kmh": speed_kmh}


def google_maps_route_urls(instance: Mapping[str, Any], route: Any, max_waypoints: int = 9,
                           travel_mode: str = "driving") -> List[str]:
    """Google Maps driving links depot -> stops -> depot, split into legs of at most 9 waypoints."""
    indices = route["indices"] if isinstance(route, Mapping) else list(route)
    pts = [instance["depot"]] + [instance["customers"][i] for i in indices] + [instance["depot"]]
    for p in pts:
        if "lat" not in p or "lng" not in p:
            raise ValueError("cvrp: Google Maps links need lat/lng for the depot and every stop")

    def ll(p: Mapping[str, Any]) -> str:
        return f"{float(p['lat']):.6f},{float(p['lng']):.6f}"

    per = max(1, min(23, int(max_waypoints)))
    urls: List[str] = []
    start = 0
    while start < len(pts) - 1:
        end = min(len(pts) - 1, start + per + 1)
        params = ["api=1", f"origin={ll(pts[start])}", f"destination={ll(pts[end])}"]
        mid = pts[start + 1:end]
        if mid:
            params.append("waypoints=" + "%7C".join(ll(p) for p in mid))
        params.append(f"travelmode={travel_mode}")
        urls.append("https://www.google.com/maps/dir/?" + "&".join(params))
        start = end
    return urls


__all__ = (
    "normalise_instance", "route_length", "route_cost", "route_duration", "route_free_flow_duration",
    "nearest_neighbour_tour", "two_opt",
    "nearest_neighbour_cvrp", "build_cvrp_qubo", "decode_assignment", "validate_cvrp", "solve_cvrp",
    "cvrp_savings", "random_cvrp_instance", "haversine_km", "estimate_road_matrix", "google_maps_route_urls",
    "TR_ROAD_FACTOR",
)

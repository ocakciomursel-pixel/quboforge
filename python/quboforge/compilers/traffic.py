# SPDX-License-Identifier: Apache-2.0
"""Traffic model of the fleet router (v0.3.1), mirroring src/compilers/traffic.mjs.

Time-of-day profiles and directed Turkish corridor congestion factors applied to
a free-flow duration matrix (minutes, depot first)::

    factor(a, b) = max over the corridors the leg crosses of corridor[profile][dir]
                   otherwise profile.urban (both ends inside a metro area)
                   otherwise profile.intercity

A corridor splits a metro area into sides A and B; the direction A -> B or B -> A
selects the factor (08:30: Bosphorus jammed towards Europe, 18:00 towards Anatolia).
The factors are a documented, deterministic planning model, replaced by Google
Routes TRAFFIC_AWARE_OPTIMAL durations when an API key is configured.
"""

from __future__ import annotations

import datetime as _dt
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence

TRAFFIC_PROFILES: Dict[str, Dict[str, Any]] = {
    "free_flow": {"key": "free_flow", "clock": None, "urban": 1.0, "intercity": 1.0},
    "morning_rush": {"key": "morning_rush", "clock": "08:30", "urban": 1.35, "intercity": 1.12},
    "midday": {"key": "midday", "clock": "13:00", "urban": 1.15, "intercity": 1.05},
    "evening_rush": {"key": "evening_rush", "clock": "18:00", "urban": 1.45, "intercity": 1.15},
    "night": {"key": "night", "clock": "23:00", "urban": 0.85, "intercity": 0.92},
}

TRAFFIC_PROFILE_ORDER = ("free_flow", "morning_rush", "midday", "evening_rush", "night")
OPTIMIZE_BY = ("distance", "duration", "cost")
DEFAULT_FUEL_COST_PER_KM = 18.5
DEFAULT_DRIVER_COST_PER_MIN = 9.0
CONGESTION_MODERATE = 1.25
CONGESTION_HEAVY = 1.6


def _in_box(p: Mapping[str, Any], b: Mapping[str, float]) -> bool:
    return b["min_lat"] <= p["lat"] <= b["max_lat"] and b["min_lng"] <= p["lng"] <= b["max_lng"]


def _box(min_lat: float, max_lat: float, min_lng: float, max_lng: float) -> Dict[str, float]:
    return {"min_lat": min_lat, "max_lat": max_lat, "min_lng": min_lng, "max_lng": max_lng}


def _factors(morning: Sequence[float], midday: Sequence[float], evening: Sequence[float], night: Sequence[float]) -> Dict[str, Dict[str, float]]:
    return {
        "free_flow": {"AB": 1.0, "BA": 1.0},
        "morning_rush": {"AB": morning[0], "BA": morning[1]},
        "midday": {"AB": midday[0], "BA": midday[1]},
        "evening_rush": {"AB": evening[0], "BA": evening[1]},
        "night": {"AB": night[0], "BA": night[1]},
    }


TRAFFIC_CORRIDORS: List[Dict[str, Any]] = [
    {
        "key": "istanbul_bosphorus",
        "city": "istanbul",
        "bbox": _box(40.75, 41.4, 27.95, 29.95),
        "side": lambda p: "B" if p["lng"] > 29.0 + max(0.0, p["lat"] - 41.0) * 0.45 else "A",
        "factors": _factors((1.55, 2.45), (1.35, 1.35), (2.55, 1.6), (0.95, 0.95)),
    },
    {
        "key": "ankara_ostim_eskisehir",
        "city": "ankara",
        "bbox": _box(39.75, 40.15, 32.4, 33.1),
        "side": lambda p: "A" if p["lng"] < 32.8 else "B",
        "factors": _factors((1.25, 1.85), (1.2, 1.2), (1.9, 1.3), (0.9, 0.9)),
    },
    {
        "key": "izmir_kemalpasa",
        "city": "izmir",
        "bbox": _box(38.25, 38.6, 26.95, 27.55),
        "side": lambda p: "A" if p["lng"] < 27.22 else "B",
        "factors": _factors((1.7, 1.2), (1.2, 1.2), (1.25, 1.75), (0.92, 0.92)),
    },
    {
        "key": "izmir_altinyol",
        "city": "izmir",
        "bbox": _box(38.38, 38.56, 26.95, 27.22),
        "side": lambda p: "A" if p["lat"] < 38.445 else "B",
        "factors": _factors((1.2, 1.8), (1.25, 1.25), (1.85, 1.25), (0.9, 0.9)),
    },
]

TRAFFIC_METROS = [
    {"key": "istanbul", "bbox": _box(40.75, 41.4, 27.95, 29.95)},
    {"key": "ankara", "bbox": _box(39.75, 40.15, 32.4, 33.1)},
    {"key": "izmir", "bbox": _box(38.25, 38.6, 26.95, 27.55)},
]


def read_traffic_profile(raw: Any) -> str:
    if raw is None or raw == "":
        return "free_flow"
    key = str(raw)
    if key not in TRAFFIC_PROFILES:
        raise ValueError(f"cvrp: unknown traffic_profile {key!r} (expected {', '.join(TRAFFIC_PROFILE_ORDER)})")
    return key


def read_optimize_by(raw: Any) -> str:
    if raw is None or raw == "":
        return "distance"
    key = str(raw)
    if key not in OPTIMIZE_BY:
        raise ValueError(f"cvrp: unknown optimize_by {key!r} (expected distance, duration or cost)")
    return key


def _has_lat_lng(p: Any) -> bool:
    return isinstance(p, Mapping) and isinstance(p.get("lat"), (int, float)) and isinstance(p.get("lng"), (int, float))


def leg_traffic_factor(a: Mapping[str, Any], b: Mapping[str, Any], profile: str) -> Dict[str, Any]:
    """Directed factor of the leg a -> b and the corridor that set it (None: profile factor)."""
    key = read_traffic_profile(profile)
    prof = TRAFFIC_PROFILES[key]
    if not (_has_lat_lng(a) and _has_lat_lng(b)):
        return {"factor": prof["urban"], "corridor": None}
    best: Optional[Dict[str, Any]] = None
    for c in TRAFFIC_CORRIDORS:
        if not (_in_box(a, c["bbox"]) and _in_box(b, c["bbox"])):
            continue
        side: Callable[[Mapping[str, Any]], str] = c["side"]
        sa, sb = side(a), side(b)
        if sa == sb:
            continue
        f = c["factors"][key]["AB" if sa == "A" else "BA"]
        if best is None or f > best["factor"]:
            best = {"factor": f, "corridor": c["key"], "direction": sa + sb}
    if best is not None:
        return best
    urban = any(_in_box(a, m["bbox"]) and _in_box(b, m["bbox"]) for m in TRAFFIC_METROS)
    return {"factor": prof["urban"] if urban else prof["intercity"], "corridor": None}


def apply_traffic_profile(durations: Any, points: Sequence[Mapping[str, Any]], profile: str = "free_flow") -> Dict[str, Any]:
    """Apply a profile to a free-flow duration matrix.

    ``durations`` is a nested list or a flat list of size m*m (the same shape is
    returned in ``duration_matrix``).
    """
    key = read_traffic_profile(profile)
    m = len(points)
    flat = len(durations) == m * m and (m == 1 or not isinstance(durations[0], (list, tuple)))
    factors = [1.0] * (m * m)
    corridor_legs = 0
    out_flat = [0.0] * (m * m)
    for a in range(m):
        for b in range(m):
            base = float(durations[a * m + b]) if flat else float(durations[a][b])
            f = 1.0
            if a != b and key != "free_flow":
                leg = leg_traffic_factor(points[a], points[b], key)
                f = leg["factor"]
                if leg["corridor"]:
                    corridor_legs += 1
            factors[a * m + b] = f
            out_flat[a * m + b] = 0.0 if a == b else base * f
    matrix: Any = out_flat if flat else [out_flat[a * m:(a + 1) * m] for a in range(m)]
    return {"duration_matrix": matrix, "factors": factors, "profile": key, "source": "corridor-model", "corridor_legs": corridor_legs}


def congestion_level(ratio: float) -> str:
    if not ratio >= CONGESTION_MODERATE:
        return "free"
    return "heavy" if ratio >= CONGESTION_HEAVY else "moderate"


def departure_time_for(profile: str, now: Optional[_dt.datetime] = None) -> Optional[str]:
    """Next future occurrence (ISO 8601, UTC) of the profile's clock time in Türkiye (UTC+3)."""
    key = read_traffic_profile(profile)
    clock = TRAFFIC_PROFILES[key]["clock"]
    if not clock:
        return None
    tz = _dt.timezone(_dt.timedelta(hours=3))
    ref = now.astimezone(tz) if now is not None else _dt.datetime.now(tz)
    h, mi = (int(x) for x in clock.split(":"))
    target = ref.replace(hour=h, minute=mi, second=0, microsecond=0)
    if target <= ref + _dt.timedelta(minutes=1):
        target += _dt.timedelta(days=1)
    return target.astimezone(_dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


__all__ = (
    "TRAFFIC_PROFILES", "TRAFFIC_PROFILE_ORDER", "TRAFFIC_CORRIDORS", "TRAFFIC_METROS", "OPTIMIZE_BY",
    "DEFAULT_FUEL_COST_PER_KM", "DEFAULT_DRIVER_COST_PER_MIN", "CONGESTION_MODERATE", "CONGESTION_HEAVY",
    "read_traffic_profile", "read_optimize_by", "leg_traffic_factor", "apply_traffic_profile",
    "congestion_level", "departure_time_for",
)

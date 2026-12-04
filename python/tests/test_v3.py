# SPDX-License-Identifier: Apache-2.0
"""v0.3.0 tests for the pure-Python CVRP on real maps (standard library only).

Run from the project root:
    python -m unittest discover -s python/tests -v
"""

from __future__ import annotations

import math
import os
import random
import sys
import unittest
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import quboforge as qf  # noqa: E402
from quboforge.compilers import cvrp as vr  # noqa: E402

FAST = {"seed": 1, "sb": {"steps": 150, "n_trajectories": 8}}


class TestVersion(unittest.TestCase):
    def test_version_matches_the_javascript_package(self) -> None:
        self.assertEqual(qf.__version__, "5.0.0")


class TestGeoCvrp(unittest.TestCase):
    def test_haversine_and_lat_lng_instances(self) -> None:
        d = vr.haversine_km({"lat": 41.0082, "lng": 28.9784}, {"lat": 39.9334, "lng": 32.8597})
        self.assertTrue(345 < d < 355, d)
        data = {
            "depot": {"lat": 40.8846, "lng": 29.3726},
            "customers": [{"lat": 40.818, "lng": 29.462, "demand": 5}, {"lat": 41.07, "lng": 28.8, "demand": 7}],
            "vehicles": 1,
            "capacity": 20,
            "road_factor": vr.TR_ROAD_FACTOR,
        }
        inst = vr.normalise_instance(data)
        self.assertEqual(inst["metric"], "haversine")
        self.assertTrue(inst["geo"])
        self.assertTrue(inst["symmetric"])
        expected = vr.haversine_km(data["depot"], data["customers"][0]) * 1.28
        self.assertAlmostEqual(inst["dist"][1], expected, places=9)
        with self.assertRaises(ValueError):
            vr.normalise_instance({**data, "customers": [{"lat": 95, "lng": 0, "demand": 1}]})

    def test_symmetric_matrix_reproduces_the_plane_solution(self) -> None:
        plane = vr.random_cvrp_instance(customers=12, vehicles=3, seed=11)
        pts = [plane["depot"]] + plane["customers"]
        matrix = [[math.hypot(a["x"] - b["x"], a["y"] - b["y"]) for b in pts] for a in pts]
        a = vr.solve_cvrp(plane, **FAST)
        b = vr.solve_cvrp({**plane, "distance_matrix": matrix}, **FAST)
        self.assertEqual(b["instance"]["metric"], "matrix")
        self.assertEqual(a["optimized"]["distance"], b["optimized"]["distance"])

    def test_two_opt_follows_the_direction_of_travel(self) -> None:
        D = [[0, 1, 10], [10, 0, 1], [1, 10, 0]]
        inst = vr.normalise_instance({"depot": {}, "customers": [{"demand": 1}, {"demand": 1}], "vehicles": 1, "capacity": 5, "distance_matrix": D})
        self.assertFalse(inst["symmetric"])
        self.assertEqual(vr.route_length(inst, [1, 0]), 30)
        self.assertEqual(vr.two_opt(inst, [1, 0]), [0, 1])
        rng = random.Random(2026)
        for _ in range(40):
            m = rng.randint(3, 10)
            M = [[0 if a == b else round(1 + 99 * rng.random(), 1) for b in range(m)] for a in range(m)]
            inst = vr.normalise_instance({"depot": {}, "customers": [{"demand": 1}] * (m - 1), "vehicles": 1, "capacity": m, "distance_matrix": M})
            route = list(range(m - 1))
            rng.shuffle(route)
            out = vr.two_opt(inst, route)
            self.assertEqual(sorted(out), list(range(m - 1)))
            self.assertLessEqual(vr.route_length(inst, out), vr.route_length(inst, route) + 1e-9)

    def test_asymmetric_solve_with_durations_validates(self) -> None:
        depot = {"lat": 38.452, "lng": 27.356}
        stops = [{"lat": 38.8, "lng": 26.97, "demand": 6}, {"lat": 38.607, "lng": 27.07, "demand": 4},
                 {"lat": 38.49, "lng": 27.01, "demand": 5}, {"lat": 38.16, "lng": 27.36, "demand": 3}]
        est = vr.estimate_road_matrix([depot] + stops)
        km = [[v * 1.2 if b > a else v for b, v in enumerate(row)] for a, row in enumerate(est["km"])]
        result = vr.solve_cvrp({"depot": depot, "customers": stops, "vehicles": 2, "capacity": 10,
                                "distance_matrix": km, "duration_matrix": est["min"]}, **FAST)
        self.assertFalse(result["instance"]["symmetric"])
        self.assertTrue(result["instance"]["has_durations"])
        self.assertTrue(result["validation"]["optimized"]["ok"], result["validation"]["optimized"]["errors"])
        for route in result["optimized"]["routes"]:
            nodes = [0] + [i + 1 for i in route["indices"]] + [0]
            self.assertAlmostEqual(route["distance"], sum(km[nodes[k - 1]][nodes[k]] for k in range(1, len(nodes))), places=9)
            self.assertEqual(len(route["legs"]), len(route["indices"]) + 1)

    def test_google_maps_links_match_the_javascript_format(self) -> None:
        instance = {"depot": {"lat": 40.8846, "lng": 29.3726},
                    "customers": [{"lat": 40.9 + i / 100, "lng": 29.1 + i / 100} for i in range(12)]}
        short = vr.google_maps_route_urls(instance, [0, 1, 2])
        self.assertEqual(short, [
            "https://www.google.com/maps/dir/?api=1&origin=40.884600,29.372600&destination=40.884600,29.372600"
            "&waypoints=40.900000,29.100000%7C40.910000,29.110000%7C40.920000,29.120000&travelmode=driving"
        ])
        long = vr.google_maps_route_urls(instance, {"indices": list(range(12))})
        self.assertEqual(len(long), 2)
        q0 = parse_qs(urlsplit(long[0]).query)
        q1 = parse_qs(urlsplit(long[1]).query)
        self.assertEqual(len(q0["waypoints"][0].split("|")), 9)
        self.assertEqual(q0["destination"][0], "40.990000,29.190000")
        self.assertEqual(q1["origin"][0], "40.990000,29.190000")
        self.assertEqual(q1["destination"][0], "40.884600,29.372600")
        with self.assertRaises(ValueError):
            vr.google_maps_route_urls({"depot": {"x": 0, "y": 0}, "customers": [{"x": 1, "y": 1}]}, [0])


if __name__ == "__main__":
    unittest.main()

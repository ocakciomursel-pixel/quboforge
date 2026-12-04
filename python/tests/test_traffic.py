# SPDX-License-Identifier: Apache-2.0
"""v0.3.1 tests for traffic-aware fleet routing (standard library only).

Run from the project root:
    python -m unittest discover -s python/tests -v
"""

from __future__ import annotations

import datetime as dt
import os
import sys
import unittest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from quboforge.compilers import cvrp as vr  # noqa: E402
from quboforge.compilers import traffic as tf  # noqa: E402

FAST = {"seed": 1, "sb": {"steps": 150, "n_trajectories": 8}}
EUROPE = {"lat": 41.067, "lng": 28.997}  # Mecidiyeköy
ASIA = {"lat": 40.992, "lng": 29.124}  # Ataşehir

# 0 -> 1 -> 2 -> 0 is 25 km / 90 min (jammed bridge on the way back);
# 0 -> 2 -> 1 -> 0 is 4 km longer and 28 minutes faster.
BYPASS = {
    "depot": {"label": "Depo"},
    "customers": [{"id": "A", "demand": 1}, {"id": "B", "demand": 1}],
    "vehicles": 1,
    "capacity": 10,
    "distance_matrix": [[0, 10, 12], [12, 0, 5], [10, 5, 0]],
    "duration_matrix": [[0, 20, 22], [30, 0, 10], [60, 10, 0]],
}


class TestTrafficModel(unittest.TestCase):
    def test_profiles_and_validation(self) -> None:
        self.assertEqual(tf.TRAFFIC_PROFILE_ORDER, ("free_flow", "morning_rush", "midday", "evening_rush", "night"))
        self.assertEqual(tf.TRAFFIC_PROFILES["morning_rush"]["clock"], "08:30")
        self.assertEqual(tf.TRAFFIC_PROFILES["evening_rush"]["clock"], "18:00")
        self.assertEqual(tf.read_traffic_profile(None), "free_flow")
        self.assertEqual(tf.read_optimize_by(None), "distance")
        with self.assertRaises(ValueError):
            tf.read_traffic_profile("rush")
        with self.assertRaises(ValueError):
            tf.read_optimize_by("fastest")

    def test_bosphorus_direction_flips_between_morning_and_evening(self) -> None:
        free = [[0, 30], [30, 0]]
        pts = [EUROPE, ASIA]
        morning = tf.apply_traffic_profile(free, pts, "morning_rush")["duration_matrix"]
        evening = tf.apply_traffic_profile(free, pts, "evening_rush")["duration_matrix"]
        self.assertGreater(morning[1][0], morning[0][1], "08:30: Anatolia -> Europe is slower")
        self.assertGreater(evening[0][1], evening[1][0], "18:00: Europe -> Anatolia is slower")
        self.assertAlmostEqual(morning[1][0], 30 * 2.45, places=9)
        self.assertAlmostEqual(evening[0][1], 30 * 2.55, places=9)
        self.assertEqual(tf.apply_traffic_profile(free, pts, "free_flow")["duration_matrix"], [[0.0, 30.0], [30.0, 0.0]])
        night = tf.apply_traffic_profile(free, pts, "night")["duration_matrix"]
        self.assertLess(night[0][1], 30)
        flat = tf.apply_traffic_profile([0.0, 30.0, 30.0, 0.0], pts, "morning_rush")["duration_matrix"]
        self.assertEqual(len(flat), 4)
        self.assertAlmostEqual(flat[2], 30 * 2.45, places=9)

    def test_ankara_and_izmir_corridors(self) -> None:
        ostim = {"lat": 39.97, "lng": 32.745}
        kizilay = {"lat": 39.92, "lng": 32.854}
        self.assertGreater(tf.leg_traffic_factor(kizilay, ostim, "morning_rush")["factor"],
                           tf.leg_traffic_factor(ostim, kizilay, "morning_rush")["factor"])
        karsiyaka = {"lat": 38.46, "lng": 27.11}
        alsancak = {"lat": 38.438, "lng": 27.142}
        leg = tf.leg_traffic_factor(karsiyaka, alsancak, "morning_rush")
        self.assertEqual(leg["corridor"], "izmir_altinyol")
        self.assertGreater(leg["factor"], tf.leg_traffic_factor(alsancak, karsiyaka, "morning_rush")["factor"])
        self.assertEqual(tf.leg_traffic_factor(EUROPE, kizilay, "evening_rush")["factor"],
                         tf.TRAFFIC_PROFILES["evening_rush"]["intercity"])

    def test_departure_time(self) -> None:
        now = dt.datetime(2026, 12, 2, 4, 0, tzinfo=dt.timezone.utc)
        self.assertIsNone(tf.departure_time_for("free_flow", now))
        self.assertEqual(tf.departure_time_for("morning_rush", now), "2026-12-02T05:30:00.000Z")
        later = dt.datetime(2026, 12, 2, 6, 0, tzinfo=dt.timezone.utc)
        self.assertEqual(tf.departure_time_for("morning_rush", later), "2026-12-03T05:30:00.000Z")
        self.assertEqual(tf.departure_time_for("evening_rush", now), "2026-12-02T15:00:00.000Z")


class TestTrafficAwareCvrp(unittest.TestCase):
    def test_duration_takes_the_bypass(self) -> None:
        by_km = vr.solve_cvrp(BYPASS, **FAST)
        by_time = vr.solve_cvrp(BYPASS, optimize_by="duration", **FAST)
        self.assertEqual(by_km["optimized"]["routes"][0]["indices"], [0, 1])
        self.assertEqual(by_time["optimized"]["routes"][0]["indices"], [1, 0])
        self.assertAlmostEqual(by_km["optimized"]["duration_min"], 90, places=9)
        self.assertAlmostEqual(by_time["optimized"]["duration_min"], 62, places=9)
        self.assertAlmostEqual(by_time["optimized"]["distance"], 29, places=9)
        self.assertAlmostEqual(by_time["saved_minutes"], 28, places=9)
        self.assertAlmostEqual(by_time["optimized"]["saved_km"], -4, places=9)
        self.assertEqual(by_time["objective"]["unit"], "min")
        self.assertEqual(by_time["instance"]["optimize_by"], "duration")
        for plan in (by_km["baseline"], by_km["optimized"], by_time["baseline"], by_time["optimized"]):
            self.assertAlmostEqual(plan["estimated_cost_tl"], plan["distance"] * 18.5 + plan["duration_min"] * 9, places=9)
            self.assertIn("saved_minutes", plan)
            self.assertIn("traffic_delay_min", plan)
        self.assertTrue(by_time["validation"]["optimized"]["ok"])
        legs = by_time["optimized"]["routes"][0]["legs"]
        self.assertEqual([leg["km"] for leg in legs], [12, 5, 12])
        self.assertEqual([leg["min"] for leg in legs], [22, 10, 30])

    def test_cost_objective(self) -> None:
        by_cost = vr.solve_cvrp(BYPASS, optimize_by="cost", **FAST)
        self.assertEqual(by_cost["optimized"]["routes"][0]["indices"], [1, 0])
        self.assertAlmostEqual(by_cost["optimized"]["estimated_cost_tl"], 1094.5, places=9)
        self.assertAlmostEqual(by_cost["saved_tl"], 178, places=9)
        fuel_only = vr.solve_cvrp(BYPASS, optimize_by="cost", driver_cost_per_min=0, **FAST)
        self.assertEqual(fuel_only["optimized"]["routes"][0]["indices"], [0, 1])
        self.assertAlmostEqual(fuel_only["optimized"]["estimated_cost_tl"], 462.5, places=9)
        custom = vr.solve_cvrp({**BYPASS, "fuelCostPerKm": 20, "driverCostPerMin": 10}, optimize_by="cost", **FAST)
        self.assertAlmostEqual(custom["optimized"]["estimated_cost_tl"], 29 * 20 + 62 * 10, places=9)
        with self.assertRaises(ValueError):
            vr.solve_cvrp(BYPASS, fuel_cost_per_km=-1, **FAST)

    def test_live_durations_and_estimates(self) -> None:
        live = vr.solve_cvrp({**BYPASS, "traffic_source": "google-live",
                              "static_duration_matrix": [[0, 18, 20], [25, 0, 9], [30, 9, 0]]},
                             optimize_by="duration", traffic_profile="morning_rush", **FAST)
        self.assertEqual(live["instance"]["traffic_source"], "google-live")
        self.assertAlmostEqual(live["optimized"]["duration_min"], 62, places=9)
        self.assertAlmostEqual(live["optimized"]["traffic_delay_min"], 8, places=9)
        data = {k: v for k, v in BYPASS.items() if k != "duration_matrix"}
        est = vr.solve_cvrp(data, **FAST)
        self.assertEqual(est["instance"]["duration_source"], "estimate")
        self.assertFalse(est["instance"]["has_durations"])
        self.assertAlmostEqual(est["optimized"]["duration_min"], 60 * est["optimized"]["distance"] / vr.ESTIMATE_SPEED_KMH, places=6)

    def test_istanbul_morning_rush_guarantee(self) -> None:
        depot = {"lat": 40.8846, "lng": 29.3726}
        stops = [
            {"lat": 41.07, "lng": 28.8, "demand": 5},  # İkitelli (Europe)
            {"lat": 41.044, "lng": 28.907, "demand": 5},  # Bayrampaşa (Europe)
            {"lat": 40.984, "lng": 29.124, "demand": 5},  # Ataşehir (Anatolia)
            {"lat": 40.818, "lng": 29.462, "demand": 5},  # Gebze (Anatolia)
            {"lat": 41.111, "lng": 29.02, "demand": 5},  # Maslak (Europe)
            {"lat": 40.889, "lng": 29.188, "demand": 5},  # Kartal (Anatolia)
        ]
        est = vr.estimate_road_matrix([depot] + stops)
        data = {"depot": depot, "customers": stops, "vehicles": 2, "capacity": 1000,
                "distance_matrix": est["km"], "duration_matrix": est["min"]}
        free = vr.solve_cvrp(data, **FAST)
        by_km = vr.solve_cvrp(data, traffic_profile="morning_rush", **FAST)
        by_time = vr.solve_cvrp(data, traffic_profile="morning_rush", optimize_by="duration", **FAST)
        by_cost = vr.solve_cvrp(data, traffic_profile="morning_rush", optimize_by="cost", **FAST)
        for r in (free, by_km, by_time, by_cost):
            self.assertTrue(r["validation"]["optimized"]["ok"], r["validation"]["optimized"]["errors"])
            self.assertEqual(r["qubo"]["extra_vehicles"], 0)
        self.assertEqual(by_km["instance"]["traffic_source"], "corridor-model")
        self.assertEqual([r["indices"] for r in by_km["optimized"]["routes"]], [r["indices"] for r in free["optimized"]["routes"]])
        self.assertGreater(by_km["optimized"]["duration_min"], free["optimized"]["duration_min"])
        self.assertGreaterEqual(by_km["optimized"]["congested_legs"], 1)
        self.assertLessEqual(by_time["optimized"]["duration_min"], by_km["optimized"]["duration_min"] + 1e-6)
        self.assertLessEqual(by_cost["optimized"]["estimated_cost_tl"], by_km["optimized"]["estimated_cost_tl"] + 1e-6)
        self.assertGreaterEqual(by_time["saved_minutes"], -1e-6)


if __name__ == "__main__":
    unittest.main()

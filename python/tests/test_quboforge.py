# SPDX-License-Identifier: Apache-2.0
"""Unit and integration tests for the pure-Python quboforge package (stdlib only).

Run from the project root:
    python -m unittest discover -s python/tests -v
"""

from __future__ import annotations

import os
import sys
import unittest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import quboforge as qf  # noqa: E402
from quboforge.compilers import cutting_stock as cs  # noqa: E402
from quboforge.compilers import cvrp as vr  # noqa: E402


def _random_qubo(n: int, seed: int) -> qf.Qubo:
    rng = qf.make_rng(seed)
    qubo = qf.create_qubo(n, offset=rng.normal())
    for k in range(n * n):
        if rng.next() < 0.6:
            qubo.Q[k] = rng.normal() * 3.0
    return qubo


def _random_bits(n: int, rng: qf.Rng):
    return [1 if rng.next() < 0.5 else 0 for _ in range(n)]


class RngTests(unittest.TestCase):
    def test_deterministic_and_in_range(self) -> None:
        a = qf.make_rng(42)
        b = qf.make_rng(42)
        xs = [a.next() for _ in range(200)]
        ys = [b.next() for _ in range(200)]
        self.assertEqual(xs, ys)
        self.assertTrue(all(0.0 <= v < 1.0 for v in xs))
        self.assertGreater(len(set(xs)), 190)
        c = qf.make_rng(43)
        self.assertNotEqual(xs[:5], [c.next() for _ in range(5)])
        self.assertEqual(sorted(qf.make_rng(1).shuffle(list(range(20)))), list(range(20)))


class QuboIsingTests(unittest.TestCase):
    def test_energy_equivalence_below_1e9(self) -> None:
        for seed in (1, 2, 3):
            report = qf.verify_equivalence(_random_qubo(12, seed), samples=64, seed=seed)
            self.assertLess(report["max_diff"], 1e-9)
            self.assertLess(report["max_round_trip"], 1e-9)

    def test_ising_to_qubo_and_back(self) -> None:
        graph = qf.random_graph(10, 0.5, seed=5, weights="pm1")
        ising = qf.max_cut_to_ising(graph)
        ising.h = [0.25 * (i - 4) for i in range(10)]
        qubo = qf.ising_to_qubo(ising)
        rng = qf.make_rng(9)
        for _ in range(32):
            x = _random_bits(10, rng)
            self.assertAlmostEqual(qf.qubo_energy(qubo, x), qf.ising_energy(ising, qf.bits_to_spins(x)), delta=1e-9)

    def test_dict_round_trip(self) -> None:
        qubo = qf.qubo_from_dict({(0, 0): -1.0, (0, 1): 2.0, (1, 2): -3.5, (2, 2): 0.5, (1, 0): 0.25}, offset=1.5)
        self.assertEqual(qubo.n, 3)
        d = qf.qubo_to_dict(qubo)
        self.assertAlmostEqual(d[(0, 1)], 2.25)
        back = qf.qubo_from_dict(d, n=3, offset=1.5)
        for code in range(8):
            x = [(code >> i) & 1 for i in range(3)]
            self.assertAlmostEqual(qf.qubo_energy(qubo, x), qf.qubo_energy(back, x), delta=1e-12)
        self.assertEqual(qf.qubo_from_dict({"0,1": 1.0, "(1, 1)": -2.0}).n, 2)

    def test_dimacs_round_trip(self) -> None:
        graph = qf.random_graph(9, 0.5, seed=3, weights="pm1")
        parsed = qf.parse_dimacs(qf.to_dimacs(graph))
        self.assertEqual(parsed.n, graph.n)
        self.assertEqual(parsed.edges, graph.edges)
        gset = qf.parse_dimacs("3 2\n1 2 1\n2 3 -1\n")
        self.assertEqual(gset.edges, [(0, 1, 1.0), (1, 2, -1.0)])

    def test_qplib_round_trip(self) -> None:
        qubo = _random_qubo(7, 11)
        parsed = qf.parse_qplib(qf.to_qplib(qubo, "roundtrip"))
        self.assertEqual(parsed["name"], "roundtrip")
        self.assertEqual(parsed["type"], "QBN")
        rng = qf.make_rng(4)
        for _ in range(32):
            x = _random_bits(7, rng)
            self.assertAlmostEqual(qf.qubo_energy(qubo, x), qf.qubo_energy(parsed["qubo"], x), delta=1e-9)

    def test_max_cut_energy_is_minus_cut(self) -> None:
        graph = qf.random_graph(12, 0.4, seed=8)
        ising = qf.max_cut_to_ising(graph)
        rng = qf.make_rng(2)
        for _ in range(16):
            s = qf.bits_to_spins(_random_bits(12, rng))
            self.assertAlmostEqual(qf.ising_energy(ising, s), -qf.cut_value(graph, s), delta=1e-9)


class SolverTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.graph = qf.random_regular_graph(12, 3, seed=512)
        cls.ising = qf.max_cut_to_ising(cls.graph)
        cls.optimum = qf.brute_force(cls.ising)

    def test_regular_graph_is_regular(self) -> None:
        degree = [0] * 12
        for i, j, _ in self.graph.edges:
            degree[i] += 1
            degree[j] += 1
        self.assertEqual(degree, [3] * 12)
        self.assertEqual(len(self.graph.edges), 18)

    def test_dsb_reaches_brute_force_optimum(self) -> None:
        result = qf.dsb(self.ising, steps=300, n_trajectories=32, seed=1)
        self.assertAlmostEqual(result["energy"], self.optimum["energy"], delta=1e-9)
        self.assertAlmostEqual(qf.ising_energy(self.ising, result["spins"]), result["energy"], delta=1e-9)
        self.assertLessEqual(result["energy"], result["raw_energy"] + 1e-12)

    def test_bsb_reaches_brute_force_optimum(self) -> None:
        result = qf.bsb(self.ising, steps=300, n_trajectories=32, seed=1)
        self.assertAlmostEqual(result["energy"], self.optimum["energy"], delta=1e-9)
        self.assertEqual(result["params"]["mode"], "bsb")

    def test_sb_history_and_schedules(self) -> None:
        result = qf.simulated_bifurcation(
            self.ising, mode="dsb", steps=120, n_trajectories=4, seed=3, schedule="cosine", history_points=30
        )
        history = result["history"]
        self.assertEqual(history["points"], 30)
        self.assertEqual(len(history["x"]), 30)
        self.assertTrue(all(-1.0 <= v <= 1.0 for row in history["x"] for v in row))
        self.assertTrue(all(e >= self.optimum["energy"] - 1e-9 for e in history["best_energy"]))
        self.assertGreater(history["bifurcated"][-1], history["bifurcated"][0])
        with self.assertRaises(ValueError):
            qf.simulated_bifurcation(self.ising, schedule="quadratic", steps=5, n_trajectories=1)

    def test_baselines_sanity(self) -> None:
        opt = self.optimum["energy"]
        sa = qf.simulated_annealing(self.ising, sweeps=150, restarts=4, seed=1)
        tabu = qf.tabu_search(self.ising, iterations=300, restarts=2, seed=1)
        gr = qf.greedy(self.ising)
        for result in (sa, tabu, gr):
            self.assertGreaterEqual(result["energy"], opt - 1e-9)
            self.assertAlmostEqual(qf.ising_energy(self.ising, result["spins"]), result["energy"], delta=1e-9)
            self.assertTrue(all(v in (-1, 1) for v in result["spins"]))
        self.assertAlmostEqual(sa["energy"], opt, delta=1e-9)
        self.assertAlmostEqual(tabu["energy"], opt, delta=1e-9)
        self.assertLess(gr["energy"], -0.5 * len(self.graph.edges))

    def test_solve_front_door(self) -> None:
        qubo = qf.ising_to_qubo(self.ising)
        result = qf.solve(qubo, solver="dsb", steps=200, n_trajectories=16, seed=2)
        self.assertAlmostEqual(qf.qubo_energy(qubo, result["x"]), result["energy"], delta=1e-9)
        with self.assertRaises(ValueError):
            qf.solve(qubo, solver="nope")


class QuantumBridgeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.graph = qf.random_regular_graph(8, 3, seed=88)
        cls.ising = qf.max_cut_to_ising(cls.graph)
        cls.ising.h = [0.1 * ((i % 3) - 1) for i in range(8)]
        cls.info = qf.energy_table(cls.ising)

    def test_energy_table_matches_direct_evaluation(self) -> None:
        for code in (0, 1, 37, 128, 255):
            s = [1 if (code >> i) & 1 else -1 for i in range(8)]
            self.assertAlmostEqual(self.info["table"][code], qf.ising_energy(self.ising, s), delta=1e-9)
        self.assertAlmostEqual(self.info["min"], qf.brute_force(self.ising)["energy"], delta=1e-9)

    def test_statevector_is_normalised(self) -> None:
        state = qf.qaoa_statevector(self.info, [0.4, 0.7], [-0.3, 0.2])
        self.assertAlmostEqual(sum(qf.probabilities(state)), 1.0, delta=1e-12)
        flat = qf.qaoa_expectation(self.info, [0.0], [0.0])
        self.assertAlmostEqual(flat, sum(self.info["table"]) / self.info["dim"], delta=1e-9)

    def test_gate_level_qasm_matches_diagonal_simulator(self) -> None:
        gammas = [0.37, -0.21]
        betas = [0.55, 0.13]
        qasm = qf.qaoa_qasm3(self.ising, p=2, gammas=gammas, betas=betas)
        gate_level = qf.simulate_qasm3(qasm)["probs"]
        diagonal = qf.probabilities(qf.qaoa_statevector(self.info, gammas, betas))
        self.assertLess(max(abs(a - b) for a, b in zip(gate_level, diagonal)), 1e-9)

    def test_parametric_qasm_inputs(self) -> None:
        qasm = qf.qaoa_qasm3(self.ising, p=1, measure_style="assign")
        report = qf.validate_qasm3(qasm)
        self.assertTrue(report["ok"], report["errors"])
        self.assertEqual(report["stats"]["inputs"], ["gamma_1", "beta_1"])
        self.assertIn("c = measure q;", qasm)
        bound = qf.simulate_qasm3(qasm, {"gamma_1": 0.37, "beta_1": 0.55})["probs"]
        diagonal = qf.probabilities(qf.qaoa_statevector(self.info, [0.37], [0.55]))
        self.assertLess(max(abs(a - b) for a, b in zip(bound, diagonal)), 1e-9)

    def test_optimize_qaoa(self) -> None:
        result = qf.optimize_qaoa(self.ising, p=2, seed=1, max_evals=240, shots=256, grid_gamma=12, grid_beta=8)
        mean = sum(self.info["table"]) / self.info["dim"]
        self.assertAlmostEqual(sum(result["probs"]), 1.0, delta=1e-9)
        self.assertLess(result["expectation"], mean - 1e-6)
        self.assertGreaterEqual(result["expectation"], result["ground_energy"] - 1e-9)
        self.assertLessEqual(result["trace"][1]["expectation"], result["trace"][0]["expectation"] + 1e-12)
        self.assertTrue(0.0 <= result["approx_ratio"] <= 1.0 + 1e-12)
        self.assertGreaterEqual(result["best_sample"]["energy"], result["ground_energy"] - 1e-9)
        report = qf.validate_qasm3(result["qasm"])
        self.assertTrue(report["ok"], report["errors"])
        self.assertEqual(report["stats"]["qubits"], 8)
        self.assertEqual(report["stats"]["measurements"], 8)
        self.assertEqual(report["stats"]["two_qubit_gates"], 2 * 2 * len(self.graph.edges))

    def test_qasm_validator_accepts_and_rejects(self) -> None:
        good = 'OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[2] q;\nbit[2] c;\nh q;\ncx q[0], q[1];\nrz(pi / 2) q[1];\nmeasure q -> c;\n'
        self.assertTrue(qf.validate_qasm3(good)["ok"])
        bell = qf.simulate_qasm3('OPENQASM 3.0;\nqubit[2] q;\nh q[0];\ncx q[0], q[1];\n')["probs"]
        for got, want in zip(bell, [0.5, 0.0, 0.0, 0.5]):
            self.assertAlmostEqual(got, want, delta=1e-12)
        bad_programs = [
            "qubit[2] q;\nh q;\n",                                   # no header
            "OPENQASM 2.0;\nqubit[2] q;\nh q;\n",                    # wrong version
            "OPENQASM 3.0;\nqubit[2] q;\nfoo q[0];\n",               # unknown gate
            "OPENQASM 3.0;\nqubit[2] q;\nh q[5];\n",                 # index out of range
            "OPENQASM 3.0;\nqubit[2] q;\nrz q[0];\n",                # missing parameter
            "OPENQASM 3.0;\nqubit[2] q;\ncx q[0], q[0];\n",          # repeated qubit
            "OPENQASM 3.0;\nqubit[2] q;\nh q",                       # missing semicolon
            "OPENQASM 3.0;\nqubit[2] q;\nbit[1] c;\nmeasure q -> c;\n",  # size mismatch
        ]
        for program in bad_programs:
            self.assertFalse(qf.validate_qasm3(program)["ok"], program)

    def test_exporters(self) -> None:
        qiskit = qf.to_qiskit(self.ising)
        pauli = qf.ising_to_pauli(self.ising)
        self.assertEqual(qiskit["num_qubits"], 8)
        self.assertTrue(all(len(label) == 8 for label, _ in qiskit["paulis"]))
        first = pauli["zz"][0]
        label = qiskit["paulis"][0][0]
        self.assertEqual(label[8 - 1 - first["i"]], "Z")
        self.assertEqual(label[8 - 1 - first["j"]], "Z")
        self.assertEqual(label.count("Z"), 2)
        self.assertIn("SparsePauliOp.from_list", qiskit["python"])
        penny = qf.to_pennylane(self.ising)
        self.assertEqual(len(penny["terms"]), len(pauli["zz"]) + len(pauli["z"]))
        self.assertIn("qml.Hamiltonian", penny["python"])
        # Pauli form reproduces the Ising energy with s_i = -Z_i (bit 1 <=> s = +1).
        s = [1, -1, 1, 1, -1, -1, 1, -1]
        zval = [-v for v in s]
        e = pauli["offset"]
        for t in pauli["zz"]:
            e += t["coeff"] * zval[t["i"]] * zval[t["j"]]
        for t in pauli["z"]:
            e += t["coeff"] * zval[t["i"]]
        self.assertAlmostEqual(e, qf.ising_energy(self.ising, s), delta=1e-9)


class CuttingStockTests(unittest.TestCase):
    def test_preset_plan_is_valid(self) -> None:
        preset = cs.CUTTING_PRESETS["metal_cabinet"]
        self.assertEqual(sum(p["qty"] for p in preset["parts"]), 68)
        result = cs.solve_cutting_stock(
            preset, solver="dsb", seed=1, max_patterns=40, random_runs=6,
            sb={"steps": 150, "n_trajectories": 8},
        )
        for name in ("baseline", "optimized", "qubo_plan", "best_heuristic"):
            report = cs.validate_plan(preset, result[name])
            self.assertTrue(report["ok"], (name, report["errors"]))
            self.assertEqual(report["missing"], 0)
            self.assertEqual(report["extra"], 0)
            self.assertEqual(report["overlaps"], 0)
            self.assertEqual(report["out_of_bounds"], 0)
            self.assertGreaterEqual(result[name]["sheet_count"], result["problem"]["lower_bound_sheets"])
        self.assertLessEqual(result["optimized"]["sheet_count"], result["best_heuristic"]["sheet_count"])
        self.assertLessEqual(result["optimized"]["sheet_count"], result["baseline"]["sheet_count"])
        savings = cs.cutting_savings(result, sheet_price=2950, jobs_per_month=20, usd_try=40)
        self.assertAlmostEqual(savings["monthly_try"], result["sheets_saved"] * 20 * 2950, delta=1e-6)

    def test_validator_detects_defects(self) -> None:
        data = {"sheet": {"w": 100, "h": 100}, "kerf": 2,
                "parts": [{"id": "a", "w": 60, "h": 40, "qty": 2, "rotate": True}]}
        problem = cs.normalise_input(data)
        good = cs.make_plan(cs.pack_shelf_ffd(problem), problem, "ffd")
        self.assertTrue(cs.validate_plan(data, good)["ok"])
        overlapping = {"sheets": [{"placements": [
            {"x": 0, "y": 0, "w": 60, "h": 40, "id": "a"},
            {"x": 61, "y": 0, "w": 60, "h": 40, "id": "a"},
        ]}]}
        report = cs.validate_plan(data, overlapping)
        self.assertFalse(report["ok"])
        self.assertEqual(report["overlaps"], 1)       # closer than the kerf
        self.assertEqual(report["out_of_bounds"], 1)  # second part leaves the sheet
        missing = {"sheets": [{"placements": [{"x": 0, "y": 0, "w": 40, "h": 60, "id": "a"}]}]}
        self.assertEqual(cs.validate_plan(data, missing)["missing"], 1)
        with self.assertRaises(ValueError):
            cs.normalise_input({"sheet": {"w": 10, "h": 10}, "parts": [{"id": "x", "w": 20, "h": 5, "qty": 1}]})

    def test_cover_qubo_energy(self) -> None:
        data = {"sheet": {"w": 100, "h": 100}, "kerf": 0,
                "parts": [{"id": "a", "w": 50, "h": 50, "qty": 4}, {"id": "b", "w": 100, "h": 50, "qty": 2}]}
        problem = cs.normalise_input(data)
        patterns = [
            {"counts": (4, 0), "used_area": 10000.0},
            {"counts": (0, 2), "used_area": 10000.0},
            {"counts": (2, 1), "used_area": 10000.0},
            {"counts": (2, 1), "used_area": 10000.0},
        ]
        qubo = cs.build_cover_qubo(problem, patterns, alpha=1.0, lambda_=2.0)
        # Exact covers cost exactly their sheet count; violations add lambda * squared error.
        self.assertAlmostEqual(qf.qubo_energy(qubo, [1, 1, 0, 0]), 2.0, delta=1e-9)
        self.assertAlmostEqual(qf.qubo_energy(qubo, [0, 0, 1, 1]), 2.0, delta=1e-9)
        self.assertAlmostEqual(qf.qubo_energy(qubo, [0, 0, 0, 0]), 2.0 * (16 + 4), delta=1e-9)
        self.assertAlmostEqual(qf.qubo_energy(qubo, [1, 1, 1, 0]), 3.0 + 2.0 * (4 + 1), delta=1e-9)


class CvrpTests(unittest.TestCase):
    def test_every_customer_visited_once_and_capacity_respected(self) -> None:
        data = vr.random_cvrp_instance(customers=10, vehicles=3, seed=7)
        result = vr.solve_cvrp(data, solver="dsb", seed=1, sb={"steps": 200, "n_trajectories": 16})
        for name in ("baseline", "baseline_2opt", "optimized"):
            report = vr.validate_cvrp(data, result[name])
            self.assertTrue(report["ok"], (name, report["errors"]))
            self.assertEqual(report["missing"], 0)
            self.assertEqual(report["repeated"], 0)
            self.assertEqual(report["capacity_violations"], 0)
            visited = sorted(i for r in result[name]["routes"] for i in r["indices"])
            self.assertEqual(visited, list(range(10)))
            self.assertLessEqual(result[name]["max_load"], data["capacity"] + 1e-9)
        self.assertLessEqual(result["baseline_2opt"]["distance"], result["baseline"]["distance"] + 1e-9)
        self.assertEqual(result["qubo"]["variables"], 30)

    def test_qubo_penalises_infeasible_assignments(self) -> None:
        data = vr.random_cvrp_instance(customers=6, vehicles=2, seed=3)
        inst = vr.normalise_instance(data)
        # A dominant assignment penalty makes the comparison independent of geometry.
        built = vr.build_cvrp_qubo(inst, assign_penalty=100.0)
        qubo = built["qubo"]
        feasible = [0] * 12
        for i in range(6):
            feasible[i * 2 + (i % 2)] = 1
        unassigned = list(feasible)
        unassigned[0] = 0
        unassigned[1] = 0
        doubled = list(feasible)
        doubled[0] = 1
        doubled[1] = 1
        e_ok = qf.qubo_energy(qubo, feasible)
        self.assertGreater(qf.qubo_energy(qubo, unassigned), e_ok)
        self.assertGreater(qf.qubo_energy(qubo, doubled), e_ok)
        slack = vr.build_cvrp_qubo(inst, capacity_mode="slack")
        self.assertGreater(slack["slack_bits"], 0)
        self.assertEqual(slack["variables"], 12 + 2 * slack["slack_bits"])

    def test_two_opt_never_lengthens_a_route(self) -> None:
        data = vr.random_cvrp_instance(customers=12, vehicles=1, seed=21, fill=1.0)
        inst = vr.normalise_instance(data)
        rng = qf.make_rng(5)
        route = rng.shuffle(list(range(12)))
        improved = vr.two_opt(inst, route)
        self.assertEqual(sorted(improved), list(range(12)))
        self.assertLessEqual(vr.route_length(inst, improved), vr.route_length(inst, route) + 1e-9)


if __name__ == "__main__":
    unittest.main()

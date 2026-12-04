# SPDX-License-Identifier: Apache-2.0
"""v0.2.0 tests for the pure-Python package (standard library; optional packages are skipped cleanly).

Run from the project root:
    python -m unittest discover -s python/tests -v
"""

from __future__ import annotations

import contextlib
import io
import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import quboforge as qf  # noqa: E402
from quboforge import ecosystem, ibm_runtime, mitiq_bridge as mb  # noqa: E402
from quboforge.compilers import bin_packing_3d as bp  # noqa: E402
from quboforge.compilers import cutting_stock as cs  # noqa: E402
from quboforge.compilers import energy_arbitrage as en  # noqa: E402
from quboforge.compilers import shift_rostering as ro  # noqa: E402

HAS_NUMPY = qf.sb.numpy_available()
FAST_CUT = {"seed": 1, "random_runs": 4, "max_patterns": 30, "sb": {"steps": 120, "n_trajectories": 6}, "decode_top": 3}


def _items(problem):
    return [t for t in problem["types"] for _ in range(t["qty"])]


def _assert_valid(test, data, plan):
    report = cs.validate_plan(data, plan)
    test.assertTrue(report["ok"], report["errors"])
    return report


class CuttingV2Tests(unittest.TestCase):
    def test_max_rects_valid_on_every_preset_in_free_mode(self) -> None:
        for preset in cs.CUTTING_PRESETS.values():
            data = dict(preset, cut_mode="free")
            problem = cs.normalise_input(data)
            items = sorted(_items(problem), key=cs.ORDERINGS["area"])
            for fit in cs.MAXRECT_RULES:
                plan = cs.make_plan(cs.pack_max_rects(problem, items, {"fit": fit}), problem, fit)
                _assert_valid(self, data, plan)

    def test_staged_strips_are_valid_and_guillotine(self) -> None:
        for key in ("metal_cabinet", "furniture_mdf"):
            data = dict(cs.CUTTING_PRESETS[key], cut_mode="guillotine")
            problem = cs.normalise_input(data)
            for orientation in ("horizontal", "vertical"):
                for stages in (2, 3):
                    sheets = cs.pack_staged(problem, _items(problem), {"orientation": orientation, "stages": stages})
                    report = _assert_valid(self, data, cs.make_plan(sheets, problem, "staged"))
                    self.assertEqual(report["non_guillotine"], 0)

    def test_guillotine_checker_and_validator(self) -> None:
        pinwheel = [
            {"x": 0, "y": 0, "w": 60, "h": 40, "id": "a"}, {"x": 60, "y": 0, "w": 40, "h": 60, "id": "a"},
            {"x": 40, "y": 60, "w": 60, "h": 40, "id": "a"}, {"x": 0, "y": 40, "w": 40, "h": 60, "id": "a"},
            {"x": 40, "y": 40, "w": 20, "h": 20, "id": "s"},
        ]
        self.assertFalse(cs.is_guillotine_layout(pinwheel))
        self.assertTrue(cs.is_guillotine_layout(pinwheel[:2]))
        base = {"sheet": {"w": 100, "h": 100}, "kerf": 0,
                "parts": [{"id": "a", "w": 60, "h": 40, "qty": 4, "rotate": True}, {"id": "s", "w": 20, "h": 20, "qty": 1}]}
        plan = {"sheets": [{"placements": pinwheel}]}
        self.assertEqual(cs.validate_plan(dict(base, cut_mode="guillotine"), plan)["non_guillotine"], 1)
        self.assertTrue(cs.validate_plan(dict(base, cut_mode="free"), plan)["ok"])

    def test_vertical_split_uses_the_column_beside_long_doors(self) -> None:
        data = {"sheet": {"w": 2800, "h": 2100}, "kerf": 4, "cut_mode": "guillotine",
                "parts": [{"id": "K1", "w": 1996, "h": 446, "qty": 4, "rotate": False},
                          {"id": "S", "w": 700, "h": 500, "qty": 4, "rotate": False}]}
        result = cs.solve_cutting_stock(data, **FAST_CUT)
        self.assertEqual(result["baseline"]["sheet_count"], 2)
        self.assertEqual(result["optimized"]["sheet_count"], 1)
        _assert_valid(self, data, result["optimized"])

    def test_guillotine_mode_excludes_max_rects(self) -> None:
        problem = cs.normalise_input(cs.CUTTING_PRESETS["furniture_mdf"])
        runs = cs.run_heuristics(problem, random_runs=3, seed=2)
        self.assertTrue(all(r["family"] != "maxrects" for r in runs))
        for run in runs:
            for sheet in run["sheets"]:
                self.assertTrue(cs.is_guillotine_layout(sheet["placements"]), run["name"])
        free = cs.normalise_input(cs.CUTTING_PRESETS["metal_cabinet"])
        self.assertTrue(any(r["family"] == "maxrects" for r in cs.run_heuristics(free, random_runs=0, light=True)))

    def test_tail_repack_keeps_every_part(self) -> None:
        data = cs.CUTTING_PRESETS["glass_facade"]
        problem = cs.normalise_input(data)
        start = cs.pack_shelf_ffd(problem)
        repacked = cs.repack_tail(problem, start, rounds=4, seed=4)
        self.assertLessEqual(len(repacked), len(start))
        _assert_valid(self, data, cs.make_plan(repacked, problem, "repack"))


class SbBackendTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.ising = qf.max_cut_to_ising(qf.random_regular_graph(12, 3, seed=512))
        cls.optimum = qf.brute_force(cls.ising)["energy"]

    def test_backend_resolution(self) -> None:
        self.assertEqual(qf.sb.resolve_backend("pure", 100, 64), "pure")
        self.assertEqual(qf.sb.resolve_backend("auto", 4, 4), "pure")
        with self.assertRaises(ValueError):
            qf.sb.resolve_backend("gpu", 10, 10)
        if not HAS_NUMPY:
            with self.assertRaises(ImportError):
                qf.sb.resolve_backend("numpy", 10, 10)

    def test_pure_backend_is_reported_and_reaches_optimum(self) -> None:
        result = qf.dsb(self.ising, steps=300, n_trajectories=16, seed=1, backend="pure")
        self.assertEqual(result["params"]["backend"], "pure")
        self.assertAlmostEqual(result["energy"], self.optimum, delta=1e-9)

    @unittest.skipUnless(HAS_NUMPY, "numpy is not installed")
    def test_numpy_backend_reaches_optimum_and_agrees_with_pure(self) -> None:
        fast = qf.dsb(self.ising, steps=300, n_trajectories=32, seed=1, backend="numpy")
        slow = qf.dsb(self.ising, steps=300, n_trajectories=32, seed=1, backend="pure")
        self.assertEqual(fast["params"]["backend"], "numpy")
        self.assertAlmostEqual(fast["energy"], self.optimum, delta=1e-9)
        self.assertAlmostEqual(qf.ising_energy(self.ising, fast["spins"]), fast["energy"], delta=1e-9)
        same = sum(1 for a, b in zip(fast["trajectory_spins"], slow["trajectory_spins"]) if a == b)
        self.assertGreaterEqual(same, 24, "most trajectories must coincide with the pure backend")
        bsb = qf.bsb(self.ising, steps=300, n_trajectories=32, seed=1, backend="numpy")
        self.assertAlmostEqual(bsb["energy"], self.optimum, delta=1e-9)

    @unittest.skipUnless(HAS_NUMPY, "numpy is not installed")
    def test_numpy_backend_history(self) -> None:
        result = qf.simulated_bifurcation(self.ising, steps=120, n_trajectories=8, seed=3, history_points=30, backend="numpy")
        history = result["history"]
        self.assertEqual(history["points"], 30)
        self.assertTrue(all(-1.0 <= v <= 1.0 for row in history["x"] for v in row))
        self.assertTrue(all(e >= self.optimum - 1e-9 for e in history["best_energy"]))


class MitiqBridgeTests(unittest.TestCase):
    def test_folding_repeats_and_inverts(self) -> None:
        ops = [{"gate": "h", "params": [], "qubits": [0]}, {"gate": "rz", "params": [0.4], "qubits": [1]},
               {"gate": "s", "params": [], "qubits": [0]}, {"gate": "cx", "params": [], "qubits": [0, 1]}]
        three = mb.fold_gates(ops, 3)
        self.assertEqual(len(three), 12)
        self.assertEqual([o["params"][0] for o in three[3:6]], [0.4, -0.4, 0.4])
        self.assertEqual([o["gate"] for o in three[6:9]], ["s", "sdg", "s"])
        with self.assertRaises(ValueError):
            mb.fold_gates(ops, 2)

    def test_noise_free_density_matrix_matches_statevector(self) -> None:
        ising = qf.max_cut_to_ising(qf.random_regular_graph(4, 3, seed=1))
        gammas, betas = [0.31, 0.57], [0.44, -0.18]
        qasm = qf.qaoa_qasm3(ising, p=2, gammas=gammas, betas=betas)
        run = mb.simulate_noisy_qasm(qasm)
        exact = qf.probabilities(qf.qaoa_statevector(qf.energy_table(ising), gammas, betas))
        self.assertLess(max(abs(a - b) for a, b in zip(run["probs"], exact)), 1e-10)
        self.assertAlmostEqual(run["trace"], 1.0, delta=1e-12)
        folded = mb.simulate_noisy_qasm(qasm, scale=3)
        self.assertLess(max(abs(a - b) for a, b in zip(folded["probs"], exact)), 1e-9)

    def test_extrapolation_formulas(self) -> None:
        scales = [1, 3, 5]
        self.assertAlmostEqual(mb.richardson_extrapolate(scales, [3 - 0.5 * s + 0.05 * s * s for s in scales]), 3.0, delta=1e-12)
        self.assertAlmostEqual(mb.linear_extrapolate(scales, [-2 + 0.25 * s for s in scales]), -2.0, delta=1e-12)
        with self.assertRaises(ValueError):
            mb.richardson_extrapolate([1, 1], [0.0, 0.0])
        probs = mb.apply_readout_error([0.7, 0.1, 0.15, 0.05], 2, 0.1)
        self.assertAlmostEqual(sum(probs), 1.0, delta=1e-12)

    def test_zne_reduces_the_error(self) -> None:
        ising = qf.max_cut_to_ising(qf.random_regular_graph(4, 3, seed=1))
        result = qf.zne_qaoa(ising, p=1, seed=1, p1=0.001, p2=0.02, max_evals=400)
        errors = [abs(r["expectation"] - result["ideal"]) for r in result["noisy"]]
        self.assertTrue(errors[0] < errors[1] < errors[2], errors)
        self.assertLess(result["errors"]["richardson"], result["errors"]["unmitigated"])

    @unittest.skipUnless(mb.mitiq_available(), "mitiq and cirq are not installed")
    def test_real_mitiq_pipeline(self) -> None:
        ising = qf.max_cut_to_ising(qf.random_regular_graph(4, 3, seed=1))
        out = mb.run_with_mitiq(ising, [0.4], [0.3], p1=0.001, p2=0.02)
        self.assertLess(out["errors"]["mitigated"], out["errors"]["unmitigated"])


class IbmRuntimeTests(unittest.TestCase):
    def test_native_rewrite_reproduces_the_logical_circuit(self) -> None:
        qasm = ('OPENQASM 3.0;\nqubit[3] q;\nh q;\nrx(0.7) q[0];\nry(-0.4) q[1];\ncx q[0], q[2];\nrz(1.1) q[2];\n'
                's q[1];\ny q[0];\ncz q[1], q[2];\nsdg q[2];\np(0.3) q[0];\n')
        program = qf.parse_qasm3(qasm)["program"]
        native = ibm_runtime.to_heron_native(program["ops"])
        self.assertTrue(all(op["gate"] in ibm_runtime.HERON_NATIVE_GATES for op in native))
        state = mb.DensityMatrix(3)
        for op in native:
            state.apply(op)
        exact = qf.simulate_qasm3(qasm)["probs"]
        self.assertLess(max(abs(a - b) for a, b in zip(state.diagonal(), exact)), 1e-9)

    def test_dry_run_on_assumed_heron_noise(self) -> None:
        ising = qf.max_cut_to_ising(qf.random_regular_graph(4, 3, seed=1))
        out = ibm_runtime.dry_run(ising, p=1, shots=500, seed=2)
        self.assertEqual(out["mode"], "dry-run")
        self.assertEqual(sum(out["counts"].values()), 500)
        self.assertLess(out["rewrite_max_deviation"], 1e-9)
        self.assertTrue(0.0 < out["estimated_success"] <= 1.0)
        self.assertEqual(len(out["best_bits"]), 4)
        self.assertGreaterEqual(out["expected_energy_noisy"], out["ground_energy"] - 1e-9)
        self.assertEqual(ibm_runtime.bits_from_key("0011"), [1, 1, 0, 0])
        self.assertEqual(ibm_runtime.key_from_code(3, 4), "0011")
        self.assertIn("sx", out["native_qasm"])

    def test_cli_dry_run_and_missing_token(self) -> None:
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = ibm_runtime.main(["--dry-run", "--nodes", "4", "--shots", "100"])
        self.assertEqual(code, 0)
        self.assertIn('"dry-run"', buf.getvalue())
        env = {k: v for k, v in os.environ.items() if k != ibm_runtime.TOKEN_ENV}
        with mock.patch.dict(os.environ, env, clear=True), contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(ibm_runtime.main(["--nodes", "4"]), 2)


class EcosystemTests(unittest.TestCase):
    def test_dimod_dictionaries_preserve_energies(self) -> None:
        rng = qf.make_rng(5)
        qubo = qf.create_qubo(6, offset=1.5)
        for k in range(36):
            if rng.next() < 0.5:
                qubo.Q[k] = rng.normal()
        lin, quad, off = ecosystem.qubo_to_dimod_dict(qubo)
        ising = qf.qubo_to_ising(qubo)
        h, J, ioff = ecosystem.ising_to_dimod_dict(ising)
        for _ in range(20):
            x = [1 if rng.next() < 0.5 else 0 for _ in range(6)]
            self.assertAlmostEqual(ecosystem.dimod_energy(lin, quad, off, x), qf.qubo_energy(qubo, x), delta=1e-9)
            s = qf.bits_to_spins(x)
            self.assertAlmostEqual(ecosystem.dimod_energy(h, J, ioff, s), qf.ising_energy(ising, s), delta=1e-9)

    def test_optional_package_report_and_openqasm(self) -> None:
        report = ecosystem.optional_packages()
        self.assertEqual(set(report), set(ecosystem.OPTIONAL_PACKAGES))
        self.assertTrue(all(isinstance(v, bool) for v in report.values()))
        ising = qf.max_cut_to_ising(qf.random_regular_graph(4, 3, seed=1))
        self.assertTrue(qf.validate_qasm3(ecosystem.to_openqasm3(ising, p=1, gammas=[0.3], betas=[0.2]))["ok"])

    @unittest.skipUnless(ecosystem.optional_packages().get("cirq"), "cirq is not installed")
    def test_cirq_circuit(self) -> None:
        ising = qf.max_cut_to_ising(qf.random_regular_graph(4, 3, seed=1))
        circuit, qubits = ecosystem.to_cirq_circuit(qf.qaoa_qasm3(ising, p=1, gammas=[0.3], betas=[0.2]))
        self.assertEqual(len(qubits), 4)
        self.assertGreater(len(list(circuit.all_operations())), 10)

    @unittest.skipUnless(ecosystem.optional_packages().get("dimod"), "dimod is not installed")
    def test_dimod_round_trip(self) -> None:
        qubo = qf.qubo_from_dict({(0, 0): -1.0, (0, 1): 2.0, (1, 1): -1.0}, offset=0.5)
        back = ecosystem.from_dimod_bqm(ecosystem.to_dimod_bqm(qubo))
        for code in range(4):
            x = [(code >> i) & 1 for i in range(2)]
            self.assertAlmostEqual(qf.qubo_energy(back, x), qf.qubo_energy(qubo, x), delta=1e-9)


class IndustryCompilerTests(unittest.TestCase):
    def test_roster_qubo_equals_hamiltonian(self) -> None:
        data = {"demand": [[1, 1, 0], [1, 0, 1]], "employees": [{"id": "a", "avoid": ["N"]}, {"id": "b", "unavailable": [[1]]}, {"id": "c"}]}
        problem = ro.normalise_roster(data)
        built = ro.build_roster_qubo(problem, 3, 5, 7, 0.75, 2)
        rng = qf.make_rng(4)
        for _ in range(25):
            x = [1 if rng.next() < 0.4 else 0 for _ in range(built["variables"])]
            on = [built["vars"][v] for v in range(built["variables"]) if x[v]]
            direct = 0.0
            for d in range(problem["D"]):
                for s in range(problem["S"]):
                    direct += 3 * (sum(1 for a in on if a["d"] == d and a["s"] == s) - problem["demand"][d][s]) ** 2
            for e in range(problem["E"]):
                mine = [a for a in on if a["e"] == e]
                for d in range(problem["D"]):
                    day = [a for a in mine if a["d"] == d]
                    direct += 5 * len(day) * (len(day) - 1) / 2
                    for a in day:
                        direct += sum(7 for b in mine if b["d"] == d + 1 and (a["s"], b["s"]) in problem["forbidden_set"])
                        direct += 2 if a["s"] in problem["employees"][e]["avoid"] else 0
                direct += 0.75 * (len(mine) - problem["target"]) ** 2
            self.assertAlmostEqual(qf.qubo_energy(built["qubo"], x), direct, delta=1e-9)

    def test_roster_preset_is_valid_and_never_worse(self) -> None:
        result = ro.solve_roster(ro.ROSTER_PRESETS["factory_3shift"], seed=1, decode_top=2, sb={"steps": 120, "n_trajectories": 4})
        self.assertEqual(result["optimized"]["hard_violations"], 0)
        self.assertLessEqual(result["optimized"]["cost"], result["baseline"]["cost"])
        self.assertEqual(len(ro.normalise_roster(ro.ROSTER_PRESETS["factory_3shift"])["forbidden"]), 3)

    def test_roster_plan_keeps_the_assignment_list(self) -> None:
        # Regression: evaluate_roster() returns "assignments" as a count and must not overwrite the list.
        result = ro.solve_roster(ro.ROSTER_PRESETS["factory_3shift"], seed=1, decode_top=2, sb={"steps": 120, "n_trajectories": 4})
        problem = ro.normalise_roster(ro.ROSTER_PRESETS["factory_3shift"])
        for name in ("baseline", "optimized"):
            plan = result[name]
            self.assertIsInstance(plan["assignments"], list)
            self.assertEqual(plan["assignment_count"], len(plan["assignments"]))
            self.assertTrue(all({"e", "d", "s"} <= set(a) for a in plan["assignments"]))
            self.assertEqual(plan["grid"], ro.roster_grid(problem, plan["assignments"]))

    def test_load_3d_is_intersection_free(self) -> None:
        data = {"container": {"l": 2400, "w": 1200, "h": 1200, "max_weight": 2000},
                "boxes": [{"id": "A", "l": 600, "w": 400, "h": 400, "weight": 20, "qty": 10, "rotate": "all"},
                          {"id": "B", "l": 800, "w": 600, "h": 500, "weight": 35, "qty": 5, "rotate": "upright"}]}
        result = bp.solve_load_3d(data, seed=1, random_runs=2, sb={"steps": 100, "n_trajectories": 6})
        for name in ("baseline", "optimized"):
            report = bp.validate_load(data, result[name])
            self.assertTrue(report["ok"], report["errors"])
            self.assertEqual(report["intersections"], 0)
        self.assertLessEqual(result["optimized"]["container_count"], result["baseline"]["container_count"])
        crash = {"containers": [{"boxes": [
            {"id": "A", "x": 0, "y": 0, "z": 0, "dx": 600, "dy": 400, "dz": 400},
            {"id": "A", "x": 300, "y": 0, "z": 0, "dx": 600, "dy": 400, "dz": 400}]}]}
        self.assertEqual(bp.validate_load(data, crash)["intersections"], 1)

    def test_energy_plan_is_valid_and_never_more_expensive(self) -> None:
        data = {"pv": [0, 50, 120, 80, 0, 0], "base_load": [40, 40, 60, 60, 50, 40], "export_price": 1.5,
                "battery": {"capacity": 100, "power": 30, "efficiency": 0.9, "initial": 20, "min": 10},
                "jobs": [{"id": "x", "duration": 2, "power": 50, "earliest": 0, "latest": 6},
                         {"id": "y", "duration": 1, "power": 30, "earliest": 2, "latest": 6}]}
        result = en.solve_energy(data, seed=1, decode_top=2, sb={"steps": 150, "n_trajectories": 6})
        self.assertTrue(result["validation"]["optimized"]["ok"], result["validation"]["optimized"]["errors"])
        self.assertLessEqual(result["optimized"]["cost"], result["baseline"]["cost"] + 1e-9)
        problem = en.normalise_energy(data)
        fixed = en.fix_battery(problem, [-1, -1, 1, 1, -1, -1])
        self.assertTrue(en.validate_energy(problem, {"starts": [0, 2], "modes": fixed})["ok"])


if __name__ == "__main__":
    unittest.main()

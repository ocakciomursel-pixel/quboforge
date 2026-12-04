# SPDX-License-Identifier: Apache-2.0
import itertools
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from quboforge.compilers import lattice_svp as svp
from quboforge.qubo_ising import bits_to_spins, ising_energy
from quboforge.quantum_bridge import validate_qasm3


class LatticeSvpTests(unittest.TestCase):
    basis = [[3, 1, 1, 0], [0, 1, 0, -1], [0, 0, 2, 1], [0, 0, 0, 1]]

    def test_all_assignments_and_ising_equivalence(self):
        c = svp.compile_lattice_svp(self.basis)
        feasible = []
        for bits in itertools.product((0, 1), repeat=c["model"].n):
            out = svp.decode_lattice_svp(c, bits)
            self.assertEqual(ising_energy(c["ising"], bits_to_spins(bits)), out["energy"])
            if out["feasible"]:
                self.assertEqual(out["energy"], out["norm_squared"])
                self.assertGreater(out["norm_squared"], 0)
                feasible.append(out["energy"])
            else:
                self.assertGreaterEqual(out["energy"], c["penalty"])
        self.assertEqual(len(feasible), 80)
        self.assertEqual(min(feasible), 2)

    def test_truncated_binary_weights_and_rank(self):
        for m in range(1, 32):
            c = svp.compile_lattice_svp(self.basis, m)
            for i in range(-m, m + 1):
                z = [i, m, -m, -i]
                out = svp.decode_lattice_svp(c, svp.encode_lattice_svp(c, z))
                self.assertTrue(out["feasible"])
                self.assertEqual(out["z"], z)
                self.assertEqual(out["energy"], out["norm_squared"])
        with self.assertRaisesRegex(ValueError, "full rank"):
            svp.compile_lattice_svp([[1, 2, 3, 4]] * 4)

    def test_exact_lll_and_cross_language_fixture(self):
        h = 2 ** 48
        near_singular = [[h + 1, h, 0, 0], [h, h - 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]
        reduced = svp.lll_reduce(near_singular)
        self.assertEqual(reduced["determinant"], 1)
        self.assertEqual(reduced["norm_squared"], 1)
        data = svp.lattice_preset()
        self.assertEqual(data["basis"], [[31, -15, -14, 15], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]])
        report = svp.benchmark_lattice_svp(data["basis"])
        self.assertEqual(report["lll"]["norm_squared"], 2)
        self.assertEqual(report["reference"]["norm_squared"], 2)
        self.assertEqual(report["barrier"], {"lower_bound": 196, "exact": 199})
        self.assertEqual([row["solver"] for row in report["results"]], ["dsb", "bsb", "sa", "tabu", "qaoa"])
        self.assertTrue(validate_qasm3(report["qasm"])["ok"])
        self.assertEqual([row["d"] for row in svp.lattice_scaling()], [256, 512, 768, 1024, 1280, 1536])


if __name__ == "__main__":
    unittest.main()

# SPDX-License-Identifier: Apache-2.0
"""Industrial compilers built on the quboforge QUBO/Ising engine."""

from . import bin_packing_3d, cutting_stock, cvrp, energy_arbitrage, lattice_svp, shift_rostering, traffic
from .bin_packing_3d import LOAD_PRESETS, solve_load_3d, validate_load
from .cutting_stock import CUTTING_PRESETS, cutting_savings, solve_cutting_stock, validate_plan
from .cvrp import cvrp_savings, random_cvrp_instance, solve_cvrp, validate_cvrp
from .energy_arbitrage import ENERGY_PRESETS, solve_energy, validate_energy
from .shift_rostering import ROSTER_PRESETS, evaluate_roster, solve_roster

COMPILERS = ("cutting_stock", "cvrp", "shift_rostering", "bin_packing_3d", "energy_arbitrage", "lattice_svp")

__all__ = (
    "COMPILERS", "cutting_stock", "cvrp", "traffic", "shift_rostering", "bin_packing_3d", "energy_arbitrage", "lattice_svp",
    "CUTTING_PRESETS", "cutting_savings", "solve_cutting_stock", "validate_plan",
    "cvrp_savings", "random_cvrp_instance", "solve_cvrp", "validate_cvrp",
    "ROSTER_PRESETS", "evaluate_roster", "solve_roster",
    "LOAD_PRESETS", "solve_load_3d", "validate_load",
    "ENERGY_PRESETS", "solve_energy", "validate_energy",
)

# SPDX-License-Identifier: Apache-2.0
"""Deterministic pseudo-random numbers (mulberry32), bit-compatible with src/rng.mjs."""

from __future__ import annotations

import math
import time
from typing import List, Optional, Sequence, TypeVar

T = TypeVar("T")

_MASK = 0xFFFFFFFF


class Rng:
    """mulberry32 generator. The same seed yields the same stream as the JS core."""

    def __init__(self, seed: int = 1) -> None:
        self._a = (int(seed) & _MASK) or 0x9E3779B9
        self._spare: Optional[float] = None

    def next(self) -> float:
        """Uniform float in [0, 1)."""
        self._a = (self._a + 0x6D2B79F5) & _MASK
        t = self._a
        t = ((t ^ (t >> 15)) * (t | 1)) & _MASK
        t = t ^ ((t + (((t ^ (t >> 7)) * (t | 61)) & _MASK)) & _MASK)
        return ((t ^ (t >> 14)) & _MASK) / 4294967296.0

    def uniform(self, lo: float = 0.0, hi: float = 1.0) -> float:
        return lo + (hi - lo) * self.next()

    def int(self, n: int) -> int:
        """Uniform integer in [0, n)."""
        return math.floor(self.next() * n)

    def normal(self) -> float:
        """Standard normal deviate (Marsaglia polar method)."""
        if self._spare is not None:
            v = self._spare
            self._spare = None
            return v
        while True:
            u = 2.0 * self.next() - 1.0
            v = 2.0 * self.next() - 1.0
            r = u * u + v * v
            if 0.0 < r < 1.0:
                break
        f = math.sqrt(-2.0 * math.log(r) / r)
        self._spare = v * f
        return u * f

    def shuffle(self, arr: List[T]) -> List[T]:
        """In-place Fisher-Yates shuffle."""
        for i in range(len(arr) - 1, 0, -1):
            j = math.floor(self.next() * (i + 1))
            arr[i], arr[j] = arr[j], arr[i]
        return arr


def make_rng(seed: int = 1) -> Rng:
    return Rng(seed)


def now() -> float:
    """Monotonic clock in milliseconds."""
    return time.perf_counter() * 1000.0


__all__: Sequence[str] = ("Rng", "make_rng", "now")

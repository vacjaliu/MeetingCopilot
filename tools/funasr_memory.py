"""Bounded, dependency-free memory cleanup for the local FunASR sidecar.

Fun-ASR-Nano repeatedly allocates temporary decoder tensors.  CUDA builds of
FunASR empty their cache after inference, but the upstream generic path does
not do the equivalent for Apple MPS.  On macOS that left both the MPS cache
and freed malloc pages charged to the long-lived Python process.

This module deliberately imports no torch/funasr packages so its scheduling
and backend behavior stay covered by the lightweight Python test suite.
"""

from __future__ import annotations

import ctypes
import gc
import os
import sys
from dataclasses import dataclass
from typing import Callable, Optional


DEFAULT_CLEANUP_EVERY = 4


def cleanup_interval(value: Optional[str]) -> int:
    """Parse MC_FUNASR_CLEANUP_EVERY; invalid values keep a safe default."""
    try:
        parsed = int(value) if value is not None else DEFAULT_CLEANUP_EVERY
    except (TypeError, ValueError):
        return DEFAULT_CLEANUP_EVERY
    return max(parsed, 1)


def cleanup_due(call_count: int, every: int) -> bool:
    return every > 0 and call_count > 0 and call_count % every == 0


def _darwin_malloc_pressure_relief() -> int:
    """Return free malloc pages to macOS; no-op on unsupported platforms."""
    if sys.platform != "darwin":
        return 0
    try:
        libc = ctypes.CDLL(None)
        relief = libc.malloc_zone_pressure_relief
        relief.argtypes = [ctypes.c_void_p, ctypes.c_size_t]
        relief.restype = ctypes.c_size_t
        return int(relief(None, 0))
    except (AttributeError, OSError):
        return 0


@dataclass(frozen=True)
class CleanupStats:
    calls: int
    collected: int
    malloc_released: int
    mps_cleared: bool
    cuda_cleared: bool


class InferenceMemoryGuard:
    """Periodically release unreferenced Python, accelerator and malloc memory."""

    def __init__(
        self,
        every: int = DEFAULT_CLEANUP_EVERY,
        collect: Callable[[], int] = gc.collect,
        malloc_relief: Callable[[], int] = _darwin_malloc_pressure_relief,
    ):
        self.every = max(int(every), 1)
        self.collect = collect
        self.malloc_relief = malloc_relief
        self.calls = 0

    @classmethod
    def from_env(cls) -> "InferenceMemoryGuard":
        return cls(cleanup_interval(os.environ.get("MC_FUNASR_CLEANUP_EVERY")))

    def after_inference(self, torch_module, force: bool = False) -> Optional[CleanupStats]:
        self.calls += 1
        if not force and not cleanup_due(self.calls, self.every):
            return None

        collected = int(self.collect())
        mps_cleared = False
        cuda_cleared = False

        backends = getattr(torch_module, "backends", None)
        mps_backend = getattr(backends, "mps", None)
        mps = getattr(torch_module, "mps", None)
        if (
            mps is not None
            and mps_backend is not None
            and callable(getattr(mps_backend, "is_available", None))
            and mps_backend.is_available()
        ):
            synchronize = getattr(mps, "synchronize", None)
            if callable(synchronize):
                synchronize()
            empty_cache = getattr(mps, "empty_cache", None)
            if callable(empty_cache):
                empty_cache()
                mps_cleared = True

        cuda = getattr(torch_module, "cuda", None)
        if (
            not mps_cleared
            and cuda is not None
            and callable(getattr(cuda, "is_available", None))
            and cuda.is_available()
        ):
            empty_cache = getattr(cuda, "empty_cache", None)
            if callable(empty_cache):
                empty_cache()
                cuda_cleared = True

        return CleanupStats(
            calls=self.calls,
            collected=collected,
            malloc_released=int(self.malloc_relief()),
            mps_cleared=mps_cleared,
            cuda_cleared=cuda_cleared,
        )

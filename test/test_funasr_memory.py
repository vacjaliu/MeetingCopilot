import unittest

from tools.funasr_memory import InferenceMemoryGuard, cleanup_due, cleanup_interval


class _Backend:
    def __init__(self, available):
        self.available = available

    def is_available(self):
        return self.available


class _Accelerator:
    def __init__(self, available):
        self.available = available
        self.synchronized = 0
        self.cleared = 0

    def is_available(self):
        return self.available

    def synchronize(self):
        self.synchronized += 1

    def empty_cache(self):
        self.cleared += 1


class _Torch:
    def __init__(self, mps_available=False, cuda_available=False):
        self.backends = type("Backends", (), {"mps": _Backend(mps_available)})()
        self.mps = _Accelerator(mps_available)
        self.cuda = _Accelerator(cuda_available)


class FunasrMemoryTest(unittest.TestCase):
    def test_parses_and_bounds_cleanup_interval(self):
        self.assertEqual(cleanup_interval(None), 4)
        self.assertEqual(cleanup_interval("8"), 8)
        self.assertEqual(cleanup_interval("0"), 1)
        self.assertEqual(cleanup_interval("bad"), 4)
        self.assertFalse(cleanup_due(3, 4))
        self.assertTrue(cleanup_due(4, 4))

    def test_releases_mps_and_malloc_memory_on_schedule(self):
        collected = []
        relieved = []
        guard = InferenceMemoryGuard(
            every=2,
            collect=lambda: collected.append(True) or 7,
            malloc_relief=lambda: relieved.append(True) or 4096,
        )
        torch = _Torch(mps_available=True)

        self.assertIsNone(guard.after_inference(torch))
        stats = guard.after_inference(torch)

        self.assertEqual(stats.collected, 7)
        self.assertEqual(stats.malloc_released, 4096)
        self.assertTrue(stats.mps_cleared)
        self.assertFalse(stats.cuda_cleared)
        self.assertEqual(torch.mps.synchronized, 1)
        self.assertEqual(torch.mps.cleared, 1)
        self.assertEqual(len(collected), 1)
        self.assertEqual(len(relieved), 1)

    def test_falls_back_to_cuda_when_mps_is_unavailable(self):
        torch = _Torch(cuda_available=True)
        stats = InferenceMemoryGuard(every=1, collect=lambda: 0, malloc_relief=lambda: 0).after_inference(torch)
        self.assertFalse(stats.mps_cleared)
        self.assertTrue(stats.cuda_cleared)
        self.assertEqual(torch.cuda.cleared, 1)


if __name__ == "__main__":
    unittest.main()

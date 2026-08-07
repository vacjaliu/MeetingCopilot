import unittest

from tools.funasr_safety import collapse_degenerate_repetition, merge_stream_text


class FunasrSafetyTest(unittest.TestCase):
    def test_merges_incremental_and_cumulative_stream_text(self):
        self.assertEqual(merge_stream_text("包括实践", "系统"), "包括实践系统")
        self.assertEqual(merge_stream_text("包括实践", "包括实践系统"), "包括实践系统")
        self.assertEqual(merge_stream_text("包括实践系统", "实践系统和评估"), "包括实践系统和评估")
        self.assertEqual(merge_stream_text("包括实践系统", "实践系统"), "包括实践系统")

    def test_collapses_a_dominant_decoder_loop(self):
        phrase = "啊包括实践系统"
        self.assertEqual(collapse_degenerate_repetition(phrase * 30 + "。"), phrase + "。")

    def test_preserves_normal_emphasis_and_non_dominant_repetition(self):
        self.assertEqual(collapse_degenerate_repetition("对对对，这个方案可以继续推进"), "对对对，这个方案可以继续推进")
        text = "测试测试测试测试之后，我们还讨论了预算、排期、风险和验收标准。"
        self.assertEqual(collapse_degenerate_repetition(text), text)


if __name__ == "__main__":
    unittest.main()

"""飛ばしたテストを、通ったことにしない（#72）"""
from contextlib import redirect_stdout
import importlib.util
import io
from pathlib import Path
import unittest

SPEC = importlib.util.spec_from_file_location("run_voice", Path(__file__).with_name("run_voice.py"))
run_voice = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(run_voice)


def outcome(body, allowed=frozenset()):
    class Case(unittest.TestCase):
        def test_it(self):
            body(self)

    result = unittest.TestResult()
    if body:
        Case("test_it").run(result)
    out = io.StringIO()
    with redirect_stdout(out):
        ok = run_voice.verdict(result, allowed)
    return ok, out.getvalue()


class VerdictTest(unittest.TestCase):
    def test_a_pass_is_a_pass(self):
        self.assertEqual(outcome(lambda case: None), (True, ""))

    def test_a_failure_is_not_a_pass(self):
        self.assertFalse(outcome(lambda case: case.fail("broken"))[0])

    def test_a_skip_is_told_and_is_not_a_pass(self):
        ok, told = outcome(lambda case: case.skipTest("numpy is not installed"))
        self.assertFalse(ok)
        self.assertIn("numpy is not installed", told)
        self.assertIn("1 件を飛ばした", told)

    def test_a_skip_only_this_system_needs_is_told(self):
        ok, told = outcome(lambda case: case.skipTest("Windows priorities"), {"Windows priorities"})
        self.assertTrue(ok)
        self.assertIn("Windows priorities", told)

    def test_no_tests_at_all_is_not_a_pass(self):
        self.assertFalse(outcome(None)[0])


if __name__ == "__main__":
    unittest.main()

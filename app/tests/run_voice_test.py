"""飛ばしたテストを、通ったことにしない（#72）"""
from contextlib import redirect_stdout
import importlib.util
import io
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest import mock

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


class MainTest(unittest.TestCase):
    def run_main(self, numpy, good=True):
        suite = unittest.defaultTestLoader.loadTestsFromTestCase(VerdictTest)
        with mock.patch.object(run_voice, "need_numpy", numpy), mock.patch.object(run_voice, "verdict", lambda _result: good), \
                mock.patch.object(run_voice.unittest.defaultTestLoader, "discover", lambda *_a, **_k: suite), \
                mock.patch.object(run_voice.sys, "stdout", io.TextIOWrapper(io.BytesIO())), mock.patch.object(run_voice.sys, "stderr", io.TextIOWrapper(io.BytesIO())):
            return run_voice.main()

    def test_the_exit_code_follows_the_verdict(self):
        self.assertEqual(self.run_main(lambda: "1"), 0)
        self.assertEqual(self.run_main(lambda: "1", good=False), 1)

    def test_no_numpy_is_not_a_pass(self):
        for error in (subprocess.CalledProcessError(1, "pip"), OSError("offline")):
            self.assertEqual(self.run_main(mock.Mock(side_effect=error)), 1)

    def test_a_broken_numpy_says_which_folder_to_delete(self):
        with TemporaryDirectory() as folder, mock.patch.object(run_voice, "numpy_home", lambda: Path(folder)), \
                mock.patch.object(run_voice.importlib.util, "find_spec", lambda _name: None), \
                mock.patch.object(run_voice.importlib, "import_module", mock.Mock(side_effect=ImportError("broken"))), \
                mock.patch.object(sys, "path", list(sys.path)):
            with self.assertRaises(OSError) as raised:
                run_voice.need_numpy()
        self.assertIn(folder, str(raised.exception))


if __name__ == "__main__":
    unittest.main()

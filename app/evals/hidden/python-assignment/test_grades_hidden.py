import os
import tempfile
import unittest

import grades


class GradesTest(unittest.TestCase):
    def test_average(self):
        self.assertAlmostEqual(grades.average([80, 90, 100]), 90.0)
        self.assertAlmostEqual(grades.average([]), 0.0)

    def test_letter_boundaries(self):
        for score, want in [(100, "S"), (90, "S"), (89, "A"), (80, "A"), (79, "B"), (70, "B"), (69, "C"), (60, "C"), (59, "D"), (0, "D")]:
            self.assertEqual(grades.letter(score), want, score)

    def test_summarize_sample(self):
        here = os.path.dirname(os.path.abspath(__file__))
        self.assertEqual(grades.summarize(os.path.join(here, "scores.csv")), {"S": 2, "A": 1, "B": 2, "C": 1, "D": 1})

    def test_summarize_empty_grades(self):
        with tempfile.NamedTemporaryFile("w", suffix=".csv", delete=False, encoding="utf-8") as f:
            f.write("name,score\nA,95\n")
            path = f.name
        try:
            self.assertEqual(grades.summarize(path), {"S": 1, "A": 0, "B": 0, "C": 0, "D": 0})
        finally:
            os.remove(path)


if __name__ == "__main__":
    unittest.main()

import unittest

from lifegame import step


class LifeGameTest(unittest.TestCase):
    def test_blinker(self):
        v = [[0, 0, 0, 0, 0], [0, 0, 1, 0, 0], [0, 0, 1, 0, 0], [0, 0, 1, 0, 0], [0, 0, 0, 0, 0]]
        h = [[0, 0, 0, 0, 0], [0, 0, 0, 0, 0], [0, 1, 1, 1, 0], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0]]
        self.assertEqual(step(v), h)
        self.assertEqual(step(h), v)

    def test_block_in_corner(self):
        g = [[1, 1, 0], [1, 1, 0], [0, 0, 0]]
        self.assertEqual(step(g), g)

    def test_edges_do_not_wrap(self):
        g = [[1, 0, 1], [0, 0, 0], [1, 0, 1]]
        self.assertEqual(step(g), [[0, 0, 0], [0, 0, 0], [0, 0, 0]])

    def test_lonely_cell_dies(self):
        self.assertEqual(step([[0, 0, 0], [0, 1, 0], [0, 0, 0]]), [[0, 0, 0], [0, 0, 0], [0, 0, 0]])


if __name__ == "__main__":
    unittest.main()

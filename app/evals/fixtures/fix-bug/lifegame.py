"""ライフゲーム（授業の課題）。端はつながっていない（外側は死んでいるセルとして数える）"""


def count_neighbors(grid, r, c):
    n = 0
    for dr in (-1, 0, 1):
        for dc in (-1, 0, 1):
            rr, cc = r + dr, c + dc
            if rr >= 0 and cc >= 0:
                n += grid[rr][cc]
    return n


def step(grid):
    rows, cols = len(grid), len(grid[0])
    new = [[0] * cols for _ in range(rows)]
    for r in range(rows):
        for c in range(cols):
            n = count_neighbors(grid, r, c)
            if grid[r][c] == 1 and n in (2, 3):
                new[r][c] = 1
            elif grid[r][c] == 0 and n == 3:
                new[r][c] = 1
    return new


if __name__ == "__main__":
    g = [
        [0, 0, 0, 0, 0],
        [0, 0, 1, 0, 0],
        [0, 0, 1, 0, 0],
        [0, 0, 1, 0, 0],
        [0, 0, 0, 0, 0],
    ]
    for _ in range(3):
        g = step(g)
        print("\n".join("".join("#" if x else "." for x in row) for row in g))
        print()

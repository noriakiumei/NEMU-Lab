import assert from "node:assert/strict";
import { test } from "node:test";
import { BOARD_FENCE, compile, parseBoard, sample, ticks } from "../src/board-script.ts";

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} と ${b}`);

test("式を計算する（かけ算の省略・べき・マイナス・関数）", () => {
  for (const [source, x, y] of [
    ["x^2 - 4x + 3", 2, -1],
    ["y = 2x(x-1)", 3, 12],
    ["-x^2", 3, -9],
    ["2^-1", 0, 0.5],
    ["2^3^2", 0, 512],
    ["2sin(pi/2)cos(0)", 0, 2],
    ["1/2x", 4, 2],
    ["x²÷2", 4, 8],
    ["f(x) = sqrt(x)+1", 9, 4],
    ["log10(100)", 0, 2],
    ["8-3-2", 0, 3],
  ]) near(compile(source)(x), y);
});

test("式でないものは読まない（コードとして動かさない）", () => {
  for (const source of ["", "alert(1)", "x+", "(x", "x;y", "constructor(1)", "window", "sin x", "1..2", "x".repeat(300)]) {
    assert.equal(compile(source), null, source);
  }
});

test("命令を読んで、段の番号を付ける", () => {
  const board = parseBoard(`title 三角形
polygon 0 0 4 0 0 3 fill yellow "S"
step 直角を見る
angle 0 0 4 0 0 3 pink
write $3^2+4^2=5^2$
step 辺をくらべる
line (0, 3) (4, 0) blue dashed "5"`);
  assert.equal(board.title, "三角形");
  assert.equal(board.steps, 2);
  assert.equal(board.square, true);
  assert.equal(board.axes, false);
  assert.deepEqual(board.shapes.map((s) => [s.kind, s.step, s.color, s.dashed, s.label]), [
    ["path", 0, "yellow", false, "S"],
    ["angle", 1, "pink", false, ""],
    ["path", 2, "blue", true, "5"],
  ]);
  assert.deepEqual(board.shapes[2].points, [[0, 3], [4, 0]]);
  assert.deepEqual(board.notes.map((n) => [n.number, n.text]), [[1, "直角を見る"], [null, "$3^2+4^2=5^2$"], [2, "辺をくらべる"]]);
});

test("読めない行は飛ばして、残りを描く", () => {
  const board = parseBoard("axes 5 1 0 3\nplot ???\nline 1 2\npoint a b\ncircle 0 0 -1\nnazo 1 2\npoint 1 2 \"A\"\nangle 0 0");
  assert.deepEqual(board.shapes.map((s) => s.kind), ["point"]);
  assert.equal(parseBoard("").shapes.length, 0);
});

test("範囲がなければ、図形が全部入るように決める", () => {
  const { range } = parseBoard("circle 0 0 3\npoint 5 1");
  assert.ok(range.x[0] < -3 && range.x[1] > 5 && range.y[0] < -3 && range.y[1] > 3);
  const one = parseBoard("point 2 2").range;
  assert.ok(one.x[0] < 2 && one.x[1] > 2 && one.y[0] < 2 && one.y[1] > 2);
  const bars = parseBoard('bar 80 "国語"\nbar 65 "数学"').range;
  assert.equal(bars.y[0], 0);
  assert.ok(bars.y[1] > 80);
  const graph = parseBoard("plot 1/x from -4 to 4").range;
  assert.ok(graph.y[1] < 20, "飛び抜けたところに合わせない");
});

test("切れ目のあるグラフは、線をつながない", () => {
  assert.equal(sample(compile("x^2"), -2, 2, [0, 4]).length, 1);
  assert.equal(sample(compile("tan(x)"), -4, 4, [-3, 3]).length, 3);
  assert.equal(sample(compile("sqrt(x)"), -2, 2, [0, 2])[0][0][0] >= 0, true);
});

test("目盛り", () => {
  assert.deepEqual(ticks([-1, 5], 7), [-1, 0, 1, 2, 3, 4, 5]);
  assert.deepEqual(ticks([0, 0.3], 3), [0, 0.1, 0.2, 0.3]);
  assert.deepEqual(ticks([0, 100], 5), [0, 20, 40, 60, 80, 100]);
});

test("返事の中の黒板を見つける（途中・2 つ・ほかのコード）", () => {
  const find = (text) => [...text.matchAll(BOARD_FENCE)].map((m) => [m[1], m[2]]);
  assert.deepEqual(find("a\n```board\npoint 1 2\n```\nb\n```board\ntitle x\n```"), [["point 1 2\n", "```"], ["title x\n", "```"]]);
  assert.deepEqual(find("a\n```board\npoint 1 2\npoi"), [["point 1 2\npoi", undefined]]);
  assert.deepEqual(find("```js\nboard\n```"), []);
  assert.deepEqual(find("```boards\nx\n```"), []);
});

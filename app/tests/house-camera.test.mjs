import assert from "node:assert/strict";
import { test } from "node:test";
import { createHouseCamera } from "../src/house-camera.ts";

const canvas = { width: 1120, height: 840 };
const house = () => {
  const camera = createHouseCamera(1536, 1024);
  camera.resize(canvas.width, canvas.height);
  return camera;
};

test("左右の部屋や手前の床に寄り、拡大後も別の点に寄れる", () => {
  const camera = house();
  for (const [x, y] of [[370, 320], [970, 280], [640, 720]]) {
    camera.zoom(canvas.width, canvas.height, [x, y]);
    const { scale, offX, offY } = camera.frame(1, canvas, 1);
    assert.equal(scale, 2);
    assert.equal(x * scale + offX, canvas.width / 2);
    assert.equal(y * scale + offY, canvas.height / 2);
  }
});

test("拡大途中で引くと家全体が中央に戻る", () => {
  const camera = house();
  const initial = camera.frame(0, canvas, 1);
  camera.zoom(canvas.width, canvas.height, [370, 320]);
  const midway = camera.frame(0.1, canvas, 1);
  assert.ok(midway.scale > initial.scale && midway.scale < 2);
  camera.zoom(canvas.width, canvas.height, null);
  assert.deepEqual(camera.frame(1, canvas, 1), initial);
});

test("端では余白を増やさず、高 DPI でもリサイズで倍率を変えない", () => {
  const camera = house();
  const large = { width: 1680, height: 1260 };
  camera.zoom(canvas.width, canvas.height, [-10, 1200]);
  assert.deepEqual(camera.frame(1, large, 1.5), { scale: 3, offX: 0, offY: 1260 - 1024 * 3 });
  camera.resize(1120, 2200);
  const tall = camera.frame(0, { width: 1680, height: 3300 }, 1.5);
  assert.equal(tall.scale, 3);
  assert.equal(tall.offY, (3300 - 1024 * 3) / 2);
});

test("背景をドラッグした分だけ絵が動き、離したあとも倍率と位置を保つ", () => {
  const camera = house();
  const large = { width: 1680, height: 1260 };
  const initial = camera.frame(0, large, 1.5);
  assert.equal(camera.canPan, false);
  camera.pan(120, 40);
  assert.deepEqual(camera.frame(0, large, 1.5), initial);
  camera.zoom(canvas.width, canvas.height, [768, 512]);
  const before = camera.frame(1, large, 1.5);
  assert.equal(camera.canPan, true);
  camera.pan(-120, 40);
  const after = camera.frame(0, large, 1.5);
  assert.deepEqual(after, { scale: before.scale, offX: before.offX - 180, offY: before.offY + 60 });
  assert.deepEqual(camera.frame(1, large, 1.5), after);
  camera.zoom(canvas.width, canvas.height, null);
  assert.equal(camera.canPan, false);
  assert.deepEqual(camera.frame(1, large, 1.5), initial);
});

test("四隅で止まり、端から逆方向にドラッグするとすぐ動く", () => {
  const camera = house();
  camera.zoom(canvas.width, canvas.height, [0, 0]);
  camera.frame(1, canvas, 1);
  camera.pan(2000, 2000);
  camera.pan(-10, -20);
  assert.deepEqual(camera.frame(0, canvas, 1), { scale: 2, offX: -10, offY: -20 });
  camera.pan(-3000, -3000);
  assert.deepEqual(camera.frame(0, canvas, 1), { scale: 2, offX: 1120 - 3072, offY: 840 - 2048 });
  camera.pan(3000, 0);
  assert.deepEqual(camera.frame(0, canvas, 1), { scale: 2, offX: 0, offY: 840 - 2048 });
  camera.pan(-3000, 3000);
  assert.deepEqual(camera.frame(0, canvas, 1), { scale: 2, offX: 1120 - 3072, offY: 0 });
});

test("拡大途中でつかんでも移動が続かず、全体が収まる方向には動かない", () => {
  const camera = house();
  const tall = { width: 1120, height: 2200 };
  camera.zoom(tall.width, tall.height, [640, 720]);
  const before = camera.frame(0.15, tall, 1);
  camera.pan(-80, 120);
  const after = camera.frame(1, tall, 1);
  assert.equal(after.scale, before.scale);
  assert.ok(Math.abs(after.offX - before.offX + 80) < 1e-6);
  assert.equal(after.offY, before.offY);
});

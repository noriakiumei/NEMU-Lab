import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

// 実行：app/ で `node --test tests/watch.test.mjs`
const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());

const { CursorWatch, flinchAt } = await vite.ssrLoadModule("/src/actor/watch.ts");

const DT = 1 / 60;
const HEIGHT = 300;
const CENTER = { x: 500, y: 600 };
// watch.ts の FACE_ABOVE（0.28）と同じ高さ
const FACE = { x: CENTER.x, y: CENTER.y - HEIGHT * 0.28 };

function run(watch, cursor, frames = 1) {
  let out = null;
  for (let i = 0; i < frames; i++) out = watch.update(DT, cursor, CENTER, HEIGHT, true);
  return out;
}

test("顔の中心を左右に細かく往復しても、見る場所が顔の中心をまたがない", () => {
  const watch = new CursorWatch();
  // 右から顔に近づく
  run(watch, { x: FACE.x + 20, y: FACE.y }, 30);
  let crossed = 0;
  let last = null;
  for (let i = 0; i < 120; i++) {
    // 1コマごとに左右 6 ピクセルずつ往復
    const out = run(watch, { x: FACE.x + (i % 2 ? 6 : -6), y: FACE.y });
    assert.ok(out);
    const side = Math.sign(out.x - FACE.x);
    if (last !== null && side !== 0 && side !== last) crossed++;
    if (side !== 0) last = side;
    assert.ok(out.x >= FACE.x, `右側を保つ（${out.x}）`);
  }
  assert.equal(crossed, 0);
});

test("顔の反対側にしばらくとどまったら、見る側を替える", () => {
  const watch = new CursorWatch();
  run(watch, { x: FACE.x + 20, y: FACE.y }, 30);
  const out = run(watch, { x: FACE.x - 20, y: FACE.y }, 120);
  assert.ok(out.x < FACE.x, `左へ替わる（${out.x}）`);
});

test("距離がほぼゼロでも NaN にならない", () => {
  const watch = new CursorWatch();
  for (let i = 0; i < 60; i++) {
    const out = run(watch, { x: FACE.x, y: FACE.y });
    if (!out) continue;
    for (const v of [out.x, out.y, out.weight, out.eyes, out.blink, out.tuck]) assert.ok(Number.isFinite(v));
  }
  // 高さ 0・NaN の位置でも NaN を返さない
  assert.doesNotThrow(() => watch.update(DT, { x: NaN, y: 1 }, CENTER, HEIGHT, true));
  const zero = watch.update(DT, { x: FACE.x, y: FACE.y }, CENTER, 0, true);
  if (zero) for (const v of [zero.x, zero.y, zero.weight, zero.eyes]) assert.ok(Number.isFinite(v));
});

test("顔の近くにとどまるあいだ、反応（まばたき＋顎を引く）は一度だけ", () => {
  const watch = new CursorWatch();
  run(watch, { x: FACE.x + 150, y: FACE.y }, 20);
  let starts = 0;
  let prev = 0;
  for (let i = 0; i < 300; i++) {
    // 顔の近くで小さく動かし続ける（入る判定と出る判定のあいだ）
    const out = run(watch, { x: FACE.x + (i % 2 ? 10 : -10), y: FACE.y + (i % 3) * 5 });
    const tuck = out?.tuck ?? 0;
    if (tuck > 0 && prev === 0) starts++;
    prev = tuck;
  }
  assert.equal(starts, 1);
  assert.equal(prev, 0, "反応のあとは落ち着く");
});

test("境目（入る距離と出る距離のあいだ）を行き来しても、反応をくり返さない", () => {
  const watch = new CursorWatch();
  let starts = 0;
  let prev = 0;
  for (let i = 0; i < 240; i++) {
    // 顔から 0.1 倍（中）と 0.16 倍（入る距離と出る距離のあいだ）を行き来する
    const d = (i % 20 < 10 ? 0.1 : 0.16) * HEIGHT;
    const tuck = run(watch, { x: FACE.x + d, y: FACE.y })?.tuck ?? 0;
    if (tuck > 0 && prev === 0) starts++;
    prev = tuck;
  }
  assert.equal(starts, 1);
});

test("反応の度合いは 0〜1 で、終わると 0", () => {
  for (let t = 0; t < 1.2; t += 0.01) {
    const { blink, tuck } = flinchAt(t);
    assert.ok(blink >= 0 && blink <= 1 && tuck >= 0 && tuck <= 1);
  }
  assert.deepEqual(flinchAt(null), { blink: 0, tuck: 0 });
  assert.deepEqual(flinchAt(5), { blink: 0, tuck: 0 });
});

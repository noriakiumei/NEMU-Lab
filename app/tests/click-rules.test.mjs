import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

// 実行：app/ で `node --test tests/click-rules.test.mjs`
// 透明な場所のクリックが下のアプリに届くか（#34）の決まり（src/click-rules.ts）
const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());

const { wantsClicks, staleHit } = await vite.ssrLoadModule("/src/click-rules.ts");

const base = {
  active: true,
  cursorInside: true,
  clicking: false,
  picking: false,
  dragging: false,
  patted: false,
  overButton: false,
  overBody: false,
  passThroughHere: false,
};

test("透明な場所（体の外）は下に通す。画面の上半分・四隅でも同じ", () => {
  assert.equal(wantsClicks(base), false);
});

test("体の上では受け取る。押しに行く場所のそばは体の上でも通す", () => {
  assert.equal(wantsClicks({ ...base, overBody: true }), true);
  assert.equal(wantsClicks({ ...base, overBody: true, passThroughHere: true }), false);
});

test("登場の前・終了の途中は、体の上でも受け取らない", () => {
  assert.equal(wantsClicks({ ...base, active: false, overBody: true, dragging: true }), false);
});

test("つかんでいるあいだは、ウィンドウの外へ出ても受け取り続ける", () => {
  assert.equal(wantsClicks({ ...base, dragging: true, cursorInside: false }), true);
});

test("撫でている・ボタンの上でも、カーソルがウィンドウの外へ出たら下に通す", () => {
  assert.equal(wantsClicks({ ...base, patted: true }), true);
  assert.equal(wantsClicks({ ...base, patted: true, cursorInside: false }), false);
  assert.equal(wantsClicks({ ...base, overButton: true, cursorInside: false }), false);
});

test("描画が止まったら、受け取るのをやめる。つかんでいる最中はやめない", () => {
  assert.equal(staleHit(true, 0, 100, 250, false), false);
  assert.equal(staleHit(true, 0, 300, 250, false), true);
  assert.equal(staleHit(false, 0, 300, 250, false), false);
  assert.equal(staleHit(true, 0, 300, 250, true), false);
});

test("AI の操作で押すところでは、体の上でも、場所を選んでもらっている途中でも、下に通す", () => {
  assert.equal(wantsClicks({ ...base, clicking: true, overBody: true, picking: true }), false);
  assert.equal(wantsClicks({ ...base, clicking: true, dragging: true }), true);
});

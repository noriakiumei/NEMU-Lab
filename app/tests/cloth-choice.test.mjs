import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("3D モデル：選んでいない・知らない値のときは、いままでのモデル", async () => {
  const { clothChoice } = await import("../src/cloth-choice.ts");
  assert.equal(clothChoice(null), "now");
  assert.equal(clothChoice(""), "now");
  assert.equal(clothChoice("now"), "now");
  assert.equal(clothChoice("baked"), "baked");
  assert.equal(clothChoice("rebuilt"), "rebuilt");
});

test("3D モデル：設定の画面に、選べる値がすべてある", () => {
  const values = [...read("settings.html").matchAll(/name="cloth" value="(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(values, ["now", "baked", "rebuilt"]);
});

test("3D モデル：「作り直し中」は、はじめは隠してある（下書きのモデルを置いた PC でだけ出す）", () => {
  assert.match(read("settings.html"), /<label id="cloth-rebuilt" hidden>/);
  assert.match(read("../.gitignore"), /^app\/public\/models\/nemu-rebuilt\.vrm$/m);
});

test("踊りの布：前もって計算した布は使わない（本人の指定、2026-12-26）", async () => {
  const { BAKED_DANCES } = await import("../src/cloth-choice.ts");
  assert.equal(BAKED_DANCES, false);
});

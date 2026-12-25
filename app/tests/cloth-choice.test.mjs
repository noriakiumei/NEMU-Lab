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
});

test("3D モデル：設定の画面に、選べる値が 2 つともある", () => {
  const values = [...read("settings.html").matchAll(/name="cloth" value="(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(values, ["now", "baked"]);
});

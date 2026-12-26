import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("関節の動き：選んでいない・知らない値のときは、いままでどおり", async () => {
  const { jointChoice } = await import("../src/joint-choice.ts");
  assert.equal(jointChoice(null), "now");
  assert.equal(jointChoice(""), "now");
  assert.equal(jointChoice("now"), "now");
  assert.equal(jointChoice("joints"), "joints");
});

test("関節の動き：設定の画面に、選べる値が 2 つともある", () => {
  const values = [...read("settings.html").matchAll(/name="joints" value="(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(values, ["now", "joints"]);
});

test("関節の動き：選ばなければ、体を読むときに試作を使わない", () => {
  const vrm = read("src/characters/vrm.ts");
  assert.match(vrm, /const limits = joints \? new JointLimits\(loaded\) : null;/);
  assert.match(vrm, /const rhythm = joints \? new ShoulderRhythm\(loaded\) : null;/);
  // いままでのモデルには使わない（コートの形が、肩の場所の動きについてこないため）
  const index = read("src/characters/index.ts");
  assert.match(index, /models\/nemu\.vrm`\);/);
  assert.match(index, /models\/nemu-next\.vrm`, undefined, true, jointChoice\(\) === "joints"\)/);
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

async function load(t) {
  const vite = await createServer({
    root: fileURLToPath(new URL("../", import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false },
    appType: "custom",
  });
  t.after(() => vite.close());
  return vite.ssrLoadModule("/src/dial-settings.ts");
}

test("性格のつまみは -2〜2 の整数に収まり、読めない値はふだんになる", async (t) => {
  const { dialStep, dialStepName, dialLevels, DIALS, DIAL_MIN, DIAL_MAX } = await load(t);

  assert.equal(dialStep("0"), 0);
  assert.equal(dialStep("2"), 2);
  assert.equal(dialStep(-1), -1);
  assert.equal(dialStep(9), DIAL_MAX);
  assert.equal(dialStep(-9), DIAL_MIN);
  assert.equal(dialStep(1.4), 1);
  assert.equal(dialStep("こわれた値"), 0);
  assert.equal(dialStep(null), 0);

  // 段階ごとに名前がちがう（つまみの横に出る）
  assert.equal(new Set([-2, -1, 0, 1, 2].map(dialStepName)).size, 5);
  assert.equal(dialStepName(0), "ふだん");

  // 保存された値は、いまのつまみの並びに合わせる。知らない id は捨てる
  const levels = dialLevels({ tension: 2, sharp: -9, なにか: 1 });
  assert.deepEqual(Object.keys(levels), DIALS.map((d) => d.id));
  assert.equal(levels.tension, 2);
  assert.equal(levels.sharp, DIAL_MIN);
  assert.equal(levels.talk, 0);
  assert.deepEqual(new Set(Object.values(dialLevels("こわれた値"))), new Set([0]));
});

test("画面のつまみの並びと名前は、バックエンド（dials.rs）と同じ", async (t) => {
  const { DIALS } = await load(t);
  const rust = readFileSync(new URL("../src-tauri/src/dials.rs", import.meta.url), "utf8");
  const pairs = [...rust.matchAll(/id: "([a-z]+)",\s+name: "([^"]+)",/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(
    pairs,
    DIALS.map((d) => [d.id, d.name]),
  );
  assert.equal(new Set(DIALS.map((d) => d.id)).size, DIALS.length);
});

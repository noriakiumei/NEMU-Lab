import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

test("テンションのつまみは -2〜2 の整数に収まり、読めない値はふだんになる", async (t) => {
  const vite = await createServer({
    root: fileURLToPath(new URL("../", import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false },
    appType: "custom",
  });
  t.after(() => vite.close());
  const { tensionStep, tensionName, TENSION_MIN, TENSION_MAX } = await vite.ssrLoadModule("/src/tension-settings.ts");

  assert.equal(tensionStep("0"), 0);
  assert.equal(tensionStep("2"), 2);
  assert.equal(tensionStep(-1), -1);
  assert.equal(tensionStep(9), TENSION_MAX);
  assert.equal(tensionStep(-9), TENSION_MIN);
  assert.equal(tensionStep(1.4), 1);
  assert.equal(tensionStep("こわれた値"), 0);
  assert.equal(tensionStep(null), 0);

  // 段階ごとに名前がちがう（つまみの横に出る）
  const names = [-2, -1, 0, 1, 2].map(tensionName);
  assert.equal(new Set(names).size, 5);
  assert.equal(tensionName(0), "ふだん");
});

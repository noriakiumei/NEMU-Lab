import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

// 実行：app/ で `node --test tests/smoothness.test.mjs`
// 動きのなめらかさ（src/smoothness.ts）：選んでいなければ、いままでどおりの回数で描く
const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());

const { SMOOTHNESS, smoothness } = await vite.ssrLoadModule("/src/smoothness.ts");

test("選んでいない・知らない値は、いままでどおり（75 回・30 回）", () => {
  for (const text of [null, "", "smooth", "fast"]) assert.equal(smoothness(text), "smooth");
  assert.deepEqual(SMOOTHNESS.smooth, { busy: 75, calm: 30 });
});

test("軽くするほど、描く回数が減る", () => {
  assert.equal(smoothness("normal"), "normal");
  assert.equal(smoothness("light"), "light");
  for (const key of ["busy", "calm"]) assert.ok(SMOOTHNESS.smooth[key] > SMOOTHNESS.normal[key] && SMOOTHNESS.normal[key] > SMOOTHNESS.light[key]);
  // ほとんど動いていないときの回数は、動いているときより多くしない
  for (const level of Object.values(SMOOTHNESS)) assert.ok(level.calm <= level.busy);
});

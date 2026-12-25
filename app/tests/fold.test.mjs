import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

// 実行：app/ で `node --test tests/fold.test.mjs`
// 長い画面を畳む（src/fold.ts）の、開いておくか・何行隠すかの決め方
const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());
const { hiddenRows, readFolds, startsOpen } = await vite.ssrLoadModule("/src/fold.ts");

test("欄の多いタブだけ、はじめは畳む。開け閉めした欄は、覚えたとおり", () => {
  assert.equal(startsOpen(undefined, 3, false), true);
  assert.equal(startsOpen(undefined, 4, false), false);
  assert.equal(startsOpen(undefined, 9, true), true);
  assert.equal(startsOpen(true, 9, false), true);
  assert.equal(startsOpen(false, 2, true), false);
});

test("壊れた記録は、何も覚えていないことにする", () => {
  for (const text of [null, "", "{", "null", "3", "[true]", '{"memory":"on"}']) assert.deepEqual(readFolds(text), {}, String(text));
  assert.deepEqual(readFolds('{"memory":true,"dials":1}'), { memory: true });
});

test("一覧は 5 行だけ見せる。あふれるのが 1 行なら、隠さない", () => {
  assert.deepEqual([0, 5, 6, 7, 45].map(hiddenRows), [0, 0, 0, 2, 40]);
});

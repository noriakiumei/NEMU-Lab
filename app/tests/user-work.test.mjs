import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

// 実行：app/ で `node --test tests/user-work.test.mjs`
// 文字を打っているあいだは、描く回数を減らし、ウィンドウの中を読まない（src/user-work.ts）
const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());

const { UserWork, TYPING_BUSY_FPS, TYPING_CALM_FPS, READ_AFTER } = await vite.ssrLoadModule("/src/user-work.ts");

test("打っているあいだだけ、描く回数を減らす", () => {
  const work = new UserWork();
  assert.equal(work.fps(75, 30), 75);
  assert.equal(work.fps(30, 30), 30);
  work.setTyping(true, 0);
  assert.equal(work.fps(75, 30), TYPING_BUSY_FPS);
  assert.equal(work.fps(30, 30), TYPING_CALM_FPS);
  // もっと少ない回数（声を作っているあいだなど）は、増やさない
  assert.equal(work.fps(10, 30), 10);
  work.setTyping(false, 1000);
  assert.equal(work.fps(75, 30), 75);
});

test("一度も打っていなければ読める。打ち終えて少しのあいだは読まない", () => {
  const work = new UserWork();
  assert.equal(work.typedWithin(READ_AFTER, 0), false);
  work.setTyping(true, 0);
  assert.equal(work.typedWithin(READ_AFTER, 60_000), true);
  work.setTyping(false, 60_000);
  assert.equal(work.typedWithin(READ_AFTER, 60_000 + READ_AFTER - 1), true);
  assert.equal(work.typedWithin(READ_AFTER, 60_000 + READ_AFTER), false);
  // 続けて「打っていない」が来ても、延ばさない
  work.setTyping(false, 90_000);
  assert.equal(work.typedWithin(READ_AFTER, 90_000), false);
});

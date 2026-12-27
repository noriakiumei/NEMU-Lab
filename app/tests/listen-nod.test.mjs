import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

// 実行：app/ で `node --test tests/listen-nod.test.mjs`
// 使う人の話の途中の間で、1 回だけうなずく（src/characters/talk-pose.ts、決定 086）
const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());

const { TalkBody } = await vite.ssrLoadModule("/src/characters/talk-pose.ts");

/** 1 秒ぶん動かして、頭のいちばん下がった角度と、最後の角度を返す */
function second(body, motion) {
  let most = 0;
  let last = 0;
  for (let i = 0; i < 60; i++) {
    const pose = {};
    body.pose(pose, { bones: {} }, { dt: 1 / 60, held: 0, floating: 0, crouch: 0, hop: 0, ...motion });
    last = pose.head?.x ?? 0;
    most = Math.max(most, last);
  }
  return { most, last };
}

test("間でうなずき、もとに戻り、くり返さない", () => {
  const body = new TalkBody();
  assert.equal(second(body, { nods: 0 }).most, 0);
  const nod = second(body, { nods: 1 });
  assert.ok(nod.most > 0.08, `${nod.most}`);
  assert.equal(nod.last, 0);
  assert.equal(second(body, { nods: 1 }).most, 0);
});

test("待機の動きには重ね、うとうとしているあいだはうなずかない", () => {
  assert.ok(second(new TalkBody(), { nods: 1, idle: { act: "shift" } }).most > 0.08);
  assert.equal(second(new TalkBody(), { nods: 1, idle: { act: "doze" } }).most, 0);
});

test("曲に乗るなど、体を使っているあいだは、うなずかない（あとからもうなずかない）", () => {
  const body = new TalkBody();
  assert.equal(second(body, { nods: 1, groove: {} }).most, 0);
  assert.equal(second(body, { nods: 1 }).most, 0);
});

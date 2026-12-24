import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

// リップシンク（src/lip-sync.ts）：声のワーカーが送る口の形から、フレームごとに出す口の絵を選ぶ

const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());

const { LipSync, pickShape, lipSpeakerFits } = await vite.ssrLoadModule("/src/lip-sync.ts");

const A = (open) => [open, 90, 2, 3, 3, 2];
const O = (open) => [open, 3, 2, 3, 2, 90];

test("開きで、閉じる・小さく・大きくを選び、いちばん確かな母音にする", () => {
  assert.deepEqual(pickShape(A(5), null), { vowel: "n", level: 0 });
  assert.deepEqual(pickShape(A(35), null), { vowel: "a", level: 1 });
  assert.deepEqual(pickShape(A(90), null), { vowel: "a", level: 2 });
  assert.deepEqual(pickShape(O(90), null), { vowel: "o", level: 2 });
});

test("しきい値のまわりでは、いまの絵を続ける（ちらつかない）", () => {
  // 大きく開いた口は、しきい値（55）を少し下回っても大きいまま
  assert.equal(pickShape(A(52), { vowel: "a", level: 2 }).level, 2);
  assert.equal(pickShape(A(52), { vowel: "a", level: 1 }).level, 1);
  // 母音は、新しい母音がはっきり上のときだけ替える
  assert.equal(pickShape([60, 48, 0, 0, 0, 52], { vowel: "a", level: 2 }).vowel, "a");
  assert.equal(pickShape([60, 20, 0, 0, 0, 80], { vowel: "a", level: 2 }).vowel, "o");
});

test("鳴っている時間に合わせてフレームを読み、終わったら止まる", () => {
  const lip = new LipSync();
  assert.equal(lip.update(0.02), null);
  // 0.1 秒ずつ「あ」「お」「閉じる」
  const frames = [...Array(5).fill(A(90)), ...Array(5).fill(O(90)), ...Array(5).fill(A(0))];
  lip.start({ fps: 50, frames });
  assert.equal(lip.active, true);
  assert.equal(lip.update(0.01)?.vowel, "a");
  assert.equal(lip.update(0.1)?.vowel, "o");
  assert.equal(lip.update(0.1)?.vowel, "n");
  // 鳴っている場所の知らせで、前へ戻す
  lip.sync(0.02);
  assert.equal(lip.update(0.06)?.vowel, "a");
  // 最後のフレームのあと、終わりの知らせが来なくても止まる
  lip.update(1);
  assert.equal(lip.active, false);
  assert.equal(lip.update(0.02), null);
});

test("同じ絵は、少しのあいだ出しておく（閉じるのはすぐ）", () => {
  const lip = new LipSync();
  // 1 フレーム（0.02 秒）ごとに あ・お が入れかわる
  lip.start({ fps: 50, frames: Array.from({ length: 20 }, (_, i) => (i % 2 ? O(90) : A(90))) });
  const seen = [];
  for (let i = 0; i < 10; i++) seen.push(lip.update(0.02)?.vowel);
  const changes = seen.filter((v, i) => i > 0 && v !== seen[i - 1]).length;
  assert.ok(changes <= 4, `替わりすぎ：${seen.join("")}`);
  lip.stop();
  assert.equal(lip.update(0.02), null);
});

test("デスクトップにいるキャラの声のときだけ動かす", () => {
  assert.equal(lipSpeakerFits("nemu", "nemu"), true);
  assert.equal(lipSpeakerFits("nelka", "nemu"), false);
  assert.equal(lipSpeakerFits("nelka", "nelka"), true);
  assert.equal(lipSpeakerFits("nemu", "nelka"), false);
  // ほかのキャラ（スライムなど）は、ネムの声で話す
  assert.equal(lipSpeakerFits("nemu", "slime"), true);
});

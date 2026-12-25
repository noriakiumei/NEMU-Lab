import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

// 実行：app/ で `node --test tests/improvements.test.mjs`
// 改善の切り替え（src/improvements.ts）：はじめは全部オフで、いままでどおりに動く
const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());

const { IMPROVEMENTS, IMPROVEMENT_AREAS, improved, readImprovements } = await vite.ssrLoadModule("/src/improvements.ts");
const { bubbleMs } = await vite.ssrLoadModule("/src/bubble.ts");
const { fold, matches } = await vite.ssrLoadModule("/src/search-text.ts");
const { Drafts, Recall } = await vite.ssrLoadModule("/src/chat-drafts.ts");

test("何も選んでいなければ、全部オフ", () => {
  assert.equal(readImprovements(null).size, 0);
  for (const { id } of IMPROVEMENTS) assert.equal(improved(id), false, id);
});

test("壊れた記録・知らない id は、オフとして扱う", () => {
  for (const text of ["", "{", "null", "3", '{"copy":true}', '["知らない"]']) assert.equal(readImprovements(text).size, 0, text);
  assert.deepEqual([...readImprovements('["copy","知らない"]')], ["copy"]);
});

test("一覧の id は重ならず、どれも置き場所と説明がある", () => {
  assert.equal(new Set(IMPROVEMENTS.map((x) => x.id)).size, IMPROVEMENTS.length);
  const areas = new Set(IMPROVEMENT_AREAS.map((x) => x.id));
  for (const x of IMPROVEMENTS) {
    assert.ok(areas.has(x.area), x.id);
    assert.ok(x.label && x.now && x.look, x.id);
  }
});

test("吹き出しの長さ：オフは 6 秒まで、オンは 15 秒まで", () => {
  assert.equal(bubbleMs("あ".repeat(60)), 6000);
  assert.equal(bubbleMs("あ".repeat(60), true), 8400);
  assert.equal(bubbleMs("あ".repeat(300), true), 15000);
  // 短いセリフは、どちらでも同じ
  assert.equal(bubbleMs("おはよう", true), bubbleMs("おはよう", false));
});

test("探すときは、かな・全角半角・大文字小文字を区別しない", () => {
  assert.equal(fold("ﾌﾟﾘﾝ ＡＢＣ"), "ぷりん abc");
  assert.ok(matches("プリンが好き", "ぷりん"));
  assert.ok(matches("TypeScript をよく使う", "ｔｙｐｅ　使う"));
  assert.ok(!matches("プリンが好き", "プリン 嫌い"));
  assert.ok(matches("なんでも", ""));
});

test("書きかけは部屋ごとに残り、消せる", () => {
  const saved = new Map();
  const store = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v), removeItem: (k) => saved.delete(k) };
  const drafts = new Drafts("d", store);
  drafts.set("nemu", "ねえ");
  drafts.set("nelka", "あのね");
  drafts.set("nelka", "");
  const again = new Drafts("d", store);
  assert.equal(again.get("nemu"), "ねえ");
  assert.equal(again.get("nelka"), "");
  again.clear();
  assert.equal(saved.size, 0);
  saved.set("d", "{");
  assert.equal(new Drafts("d", store).get("nemu"), "");
});

test("↑ で前に送った文、↓ で戻る。書きかけがあるときは動かない", () => {
  const recall = new Recall();
  const sent = ["一", "二"];
  assert.equal(recall.move(sent, "書きかけ", 1), null);
  assert.equal(recall.move(sent, "", 1), "二");
  assert.equal(recall.move(sent, "二", 1), "一");
  assert.equal(recall.move(sent, "一", 1), null);
  assert.equal(recall.move(sent, "一", -1), "二");
  assert.equal(recall.move(sent, "二", -1), "");
  assert.equal(recall.move(sent, "", -1), null);
  // 呼び出した文を書きかえたら、書きかけになる
  assert.equal(recall.move(sent, "", 1), "二");
  assert.equal(recall.move(sent, "二だよ", 1), null);
  assert.equal(recall.move([], "", 1), null);
});

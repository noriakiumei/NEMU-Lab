// node --test tools/dev-record/check.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { PROGRESS, addedLines, check, waiver } from "./check.mjs";

const RECORD = ["## 2026-12-17 14:30 JST　声を替える", "- 目的：", "- 変更したファイル：", "- テスト：", "- 未検証：", "- 次の再開地点："];
const run = (files, added = {}, texts = [""]) => check({ files, added, texts });

test("コードが変わって記録がなければ落ちる", () => {
  assert.equal(run(["app/src/chat.ts"]).length, 1);
});
test("コードと一緒に、項目のそろった記録があれば通る", () => {
  assert.deepEqual(run(["app/src/chat.ts", PROGRESS], { [PROGRESS]: RECORD }), []);
});
test("日時と項目の抜けを言う", () => {
  const errors = run(["app/src/chat.ts", PROGRESS], { [PROGRESS]: ["## 声を替える", "- 目的：", "- 変更："] });
  assert.equal(errors.length, 2);
  assert.match(errors[1], /テスト」「未検証」「次/);
});
test("文書だけの変更と、コードのフォルダの中の .md は記録がなくてよい", () => {
  assert.deepEqual(run(["docs/voice.md", "app/README.md"]), []);
});
test("理由のある「不要」は通し、理由のないもの・ひな形のコメントは通さない", () => {
  assert.deepEqual(run(["app/src/chat.ts"], {}, ["誤字を直す\n\n開発記録：不要（コメントの誤字だけ）"]), []);
  assert.equal(run(["app/src/chat.ts"], {}, ["開発記録：不要"]).length, 1);
  assert.equal(waiver(["<!-- 開発記録：不要（理由） -->"]), null);
});
test("文書の絶対パスと、認証情報の形を見つける。値は出さない", () => {
  assert.equal(run([], { "docs/a.md": ["`C:\\Users\\someone\\repo` で動かす"] }).length, 1);
  assert.deepEqual(run([], { "docs/a.md": ["`%LOCALAPPDATA%\\NEMU`"] }), []);
  const key = "sk-" + "a".repeat(30);
  const errors = run([], { "app/src/a.ts": [`const k = "${key}"`] });
  assert.equal(errors.length, 1);
  assert.ok(!errors[0].includes(key));
});
test("差分から、足した行だけを取り出す", () => {
  assert.deepEqual(addedLines("--- a/x.md\n+++ b/x.md\n@@ -1 +1,2 @@\n-a\n+b\n+c\n--- a/y\n+++ /dev/null\n-z"), { "x.md": ["b", "c"] });
});

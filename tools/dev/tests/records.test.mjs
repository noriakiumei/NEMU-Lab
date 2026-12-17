import assert from "node:assert/strict";
import { test } from "node:test";
import { RECORD, SECTIONS, addedLines, check, sections, template, waiver } from "../lib/records.mjs";
import { isPush } from "../hook.mjs";

const PATH = "docs/records/2026/2026-12-17-1430-voice.md";
const full = SECTIONS.map((s) => `## ${s}\n\nなし\n`).join("\n");
const run = (files, o = {}) => check({ files, added: {}, texts: [""], ...o });

test("コードが変わって記録がなければ落ちる。どの領域でも同じ", () => {
  for (const f of ["app/src/chat.ts", "app/src-tauri/experience/src/db.rs", "server/src/index.ts", "tools/dev/dev.mjs", ".github/workflows/a.yml"]) assert.equal(run([f]).length, 1, f);
});
test("項目のそろった記録があれば通る。空の項目は名前を言う", () => {
  assert.deepEqual(run(["app/src/chat.ts", PATH], { records: { [PATH]: full } }), []);
  const errors = run(["app/src/chat.ts", PATH], { records: { [PATH]: full.replace("## 確かめたこと\n\nなし", "## 確かめたこと\n\n<!-- あとで -->") } });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /「確かめたこと」/);
});
test("ひな形のままでは通らない。名前は日本時間の日時で始まる", () => {
  const t = template({ slug: "chat-scroll", issue: 12, areas: ["画面"], ai: "codex", now: new Date("2026-12-17T16:05:00Z") });
  assert.equal(t.path, "docs/records/2026/2026-12-18-0105-chat-scroll.md");
  assert.match(t.path, RECORD);
  assert.match(t.text, /#12/);
  assert.equal(run([t.path], { records: { [t.path]: t.text } }).length, 1);
  assert.throws(() => template({ slug: "../x" }));
});
test("文書だけの変更と、コードのフォルダの中の .md は記録がなくてよい", () => {
  assert.deepEqual(run(["docs/voice.md", "app/README.md"]), []);
});
test("記録のフォルダの、決まりに合わない名前を言う", () => {
  assert.equal(run(["docs/records/memo.md"]).length, 1);
  assert.deepEqual(run(["docs/records/README.md"]), []);
});
test("理由のある「不要」は通し、理由のないもの・ひな形のコメントは通さない", () => {
  assert.deepEqual(run(["app/src/chat.ts"], { texts: ["誤字を直す\n\n開発記録：不要（コメントの誤字だけ）"] }), []);
  assert.equal(run(["app/src/chat.ts"], { texts: ["開発記録：不要"] }).length, 1);
  assert.equal(waiver(["<!-- 開発記録：不要（理由） -->"]), null);
});
test("文書の絶対パスと、認証情報の形を見つける。値は出さない", () => {
  const own = "C:\\Users\\" + "someone\\repo";
  assert.equal(run([], { added: { "docs/a.md": [own] } }).length, 1);
  assert.deepEqual(run([], { added: { "docs/a.md": ["`%LOCALAPPDATA%\\NEMU`"] } }), []);
  const key = "sk-" + "a".repeat(30);
  const errors = run([], { added: { "app/src/a.ts": [`const k = "${key}"`] }, texts: ["開発記録：不要（試し）"] });
  assert.equal(errors.length, 1);
  assert.ok(!errors[0].includes(key));
});
test("差分から、足した行だけを取り出す。改行が CRLF の記録も読める", () => {
  assert.deepEqual(addedLines("--- a/x.md\n+++ b/x.md\n@@ -1 +1,2 @@\n-a\n+b\n+c\n--- a/y\n+++ /dev/null\n-z"), { "x.md": ["b", "c"] });
  assert.equal(sections("# a\r\n## 目的\r\n\r\nb\r\n")["目的"], "b");
});
test("push と PR の作成だけを見分ける", () => {
  assert.ok(isPush("git -C x push origin a"));
  assert.ok(isPush("gh pr create --fill"));
  assert.ok(!isPush("git status; echo push"));
});

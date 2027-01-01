import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const vite = await createServer({ root: fileURLToPath(new URL("../", import.meta.url)), configFile: false, server: { middlewareMode: true, ws: false }, appType: "custom" });
after(() => vite.close());
const { brainRows, causeNote, earlyNote, heldNote, rowNote, stageRows, workRows } = await vite.ssrLoadModule("/src/hear-pace.ts");

test("a stage that was never measured is not shown as zero", () => {
  const some = { count: 12, middle: 1.234, slow: 3.96 };
  assert.deepEqual(stageRows({ stages: [some, null, null, null, null] }).slice(0, 2), [["話し終わりを待つ", "12 回", "1.2 秒", "4.0 秒"], ["文字にする", "0 回", "—", "—"]]);
  assert.equal(stageRows({ stages: [] }).length, 5);
  assert.equal(workRows({ work: [null, some, null] })[1][2], "1.2 秒");
});

test("the notes count the answers prepared ahead and the marks", () => {
  assert.equal(heldNote({ held: 0 }), "");
  assert.match(heldNote({ held: 2 }), /2 回は、合計に入れていません/);
  assert.match(earlyNote({ early: { used: 5, none: 1 }, drops: 3, guesses: [4, 2] }), /使った 5 回・捨てて考え直した 0 回・先に考え始めなかった 1 回。.*3 個/);
  assert.match(earlyNote({ early: {}, drops: 0, guesses: [4, 2] }), /4 回のうち、当たって出だしから話したのは 2 回/);
  assert.match(causeNote({ causes: {}, count: 4 }), /まだありません/);
  assert.equal(causeNote({ causes: { brain: 1, misheard: 2 }, count: 9 }), "会話と合わない返事：9 回のうち 3 回。聞き間違い 2・頭脳そのもの 1。");
});

test("each brain has its own row, and what is not known is said so", () => {
  const spread = { count: 2, middle: 1, slow: 1.4 };
  assert.deepEqual(brainRows({ brains: [{ with: "Claude Code・sonnet・low", count: 3, brain: spread, total: spread, off: 1 }, { with: "", count: 1, brain: null, total: null, off: 0 }] }), [
    ["Claude Code・sonnet・low", "3 回", "1.0 秒 ／ 1.4 秒", "1.0 秒 ／ 1.4 秒", "1 回"],
    ["（分からない）", "1 回", "—", "—", "0 回"],
  ]);
});

test("one answer shows where its time went", () => {
  const row = { wait: 1.2, text: 0.04, held: 0, think: 2, voice: 0.85, total: 4.09, early: "used", cold: false, with: "Claude Code", end: "said" };
  assert.equal(rowNote(row), "待つ 1.2＋文字 0.0＋考える 2.0＋声 0.8＝4.1 秒・先に考えた返事を使った・Claude Code");
  assert.equal(rowNote({ ...row, wait: null, held: 3, think: null, voice: null, total: null, early: "none", cold: true, with: "", end: "silent" }), "文字 0.0＋前の返事を待つ 3.0（秒）・黙っていた・頭脳の起動をふくむ");
});

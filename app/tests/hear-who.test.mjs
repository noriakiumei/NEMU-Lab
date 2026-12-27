import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const vite = await createServer({ root: fileURLToPath(new URL("../", import.meta.url)), configFile: false, server: { middlewareMode: true, ws: false }, appType: "custom" });
after(() => vite.close());
const { groupRows, labelNote, recentRows, whoNote } = await vite.ssrLoadModule("/src/hear-who.ts");

const MB = 1024 ** 2;
const state = (over = {}) => ({ ready: true, size: 25 * MB, got: 0, phase: "idle", seconds: null, registered: null, error: null, label: "none", label_left: null, total: 0, kept: false, groups: [], recent: [], ms: null, ...over });

test("the note says what is going on while a voice is registered", () => {
  assert.match(whoNote(state({ ready: false })), /モデルを取ります/);
  assert.match(whoNote(state({ phase: "fetching", got: 5 * MB })), /5(\.0)? MB \/ 25(\.0)? MB/);
  assert.match(whoNote(state({ phase: "recording" })), /マイクを開いて/);
  assert.match(whoNote(state({ phase: "recording", seconds: 9.8 })), /9 秒。15 秒より長く/);
  assert.match(whoNote(state({ phase: "recording", seconds: 16 })), /「終わる」を押すか/);
  assert.match(whoNote(state({ error: "短い", registered: "2026-12-27T18:00:00+09:00" })), /^登録できませんでした。（短い） 登録してあります/);
});

test("the note says how long the chosen label stays", () => {
  assert.equal(labelNote({ label: "none", label_left: null }), "");
  assert.equal(labelNote({ label: "me", label_left: 541 }), "あと 10 分、「本人」の印を付けます。");
  assert.equal(labelNote({ label: "tv", label_left: 0 }), "あと 1 分、「テレビ」の印を付けます。");
});

test("scores are listed by label, and a missing score is not shown as zero", () => {
  assert.deepEqual(groupRows([
    { label: "me", part: "talk", count: 3, voice: [0.5, 0.612, 0.7], mic: null },
    { label: "tv", part: "after", count: 1, voice: [-0.02, -0.02, -0.02], mic: [0, 0, 0] },
  ]), [["本人", "話の区切り", "3", "0.61（0.50〜0.70）", "—"], ["テレビ", "声を休めたあと", "1", "-0.02（-0.02〜-0.02）", "0.00（0.00〜0.00）"]]);
  const [row] = recentRows([{ at: "2026-12-27T18:00:00+09:00", part: "before", label: "other", voice: null, mic: 0.3, seconds: 2.04, pc: true, reading: true, did: "went-on" }]);
  assert.deepEqual(row.slice(1), ["ほかの人", "声を休める前", "—", "0.30", "2.0 秒", "読み上げ中・PC の音あり", "読み上げを続けた"]);
});

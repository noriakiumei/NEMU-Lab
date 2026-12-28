import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const vite = await createServer({ root: fileURLToPath(new URL("../", import.meta.url)), configFile: false, server: { middlewareMode: true, ws: false }, appType: "custom" });
after(() => vite.close());
const { lengthNote, noticeName, noticeNote } = await vite.ssrLoadModule("/src/notices.ts");

const none = { sudden: false, overMe: false, call: false, laughed: false, sang: false };
const song = { what: "music", sure: "clear", from: "pc", at: "2026-12-28T23:10:05+09:00", seconds: 42.4, going: true, cues: none };

test("the name says what it is and how sure it is, without a score", () => {
  assert.equal(noticeName(song), "曲（はっきり）");
  assert.equal(noticeName({ ...song, what: "someone", sure: "maybe", from: "mic" }), "あなたではない声（たぶん）");
  assert.equal(noticeName({ ...song, what: "unknown", sure: "unknown", from: "mic" }), "分からない声");
  assert.equal(noticeName({ ...song, what: "unknown", sure: "unknown", cues: { ...none, call: true } }), "分からない音（通話中）");
});

test("only the hints that are known are shown", () => {
  assert.match(noticeNote(song), /^PC・.* から 42 秒$/);
  const cues = { ...none, title: "夜の歌", bpm: 119.6, lively: 1.24, loud: -20.4, sudden: true, overMe: true, with: "talk" };
  assert.match(noticeNote({ ...song, cues }), /「夜の歌」・テンポ 120・にぎやかさ ふだんの 1\.2 倍・大きさ -20 dB・急に大きくなった・あなたの声と重なった・一緒に 話し声$/);
  assert.match(noticeNote({ ...song, what: "me", from: "mic", cues: { ...none, laughed: true } }), /^マイク・.*・笑った$/);
});

test("a length is never shown as zero", () => {
  assert.deepEqual([0.2, 59.6, 125, 180].map(lengthNote), ["1 秒", "1 分", "2 分 5 秒", "3 分"]);
});

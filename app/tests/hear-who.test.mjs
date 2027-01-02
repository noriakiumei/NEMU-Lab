import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const vite = await createServer({ root: fileURLToPath(new URL("../", import.meta.url)), configFile: false, server: { middlewareMode: true, ws: false }, appType: "custom" });
after(() => vite.close());
const { canMood, checkNote, didText, groupRows, kindModelNote, kindNote, kindRows, labelNote, limitsNote, mineNote, moodRows, needsKinds, pressed, rowNote, slipNote, againstNote, toneNote, usualNote, whoNote } = await vite.ssrLoadModule("/src/hear-who.ts");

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
  assert.equal(labelNote({ label: "me", label_left: 541 }), "あと 10 分、「自分：NEMU. に話した」の印を付けます。");
  assert.equal(labelNote({ label: "tv", label_left: 0 }), "あと 1 分、「テレビ」の印を付けます。");
});

const group = (labels, over = {}) => ({ labels, part: "talk", count: 3, voice: null, reacted: 0, right: 0, missed: 0, wrong: 0, slips: 0, letters: 0, ...over });

test("scores are listed by label, and a missing score is not shown as zero", () => {
  assert.deepEqual(groupRows([
    group(["me"], { voice: [0.5, 0.612, 0.7], reacted: 2, right: 2, missed: 1, slips: 3, letters: 40 }),
    group(["me", "friend"], { part: "after", count: 1 }),
  ]), [
    ["自分：NEMU. に話した", "話の区切り", "3 回のうち 2 回", "3 回のうち 2 回", "8%", "0.61（0.50〜0.70）"],
    ["自分：NEMU. に話した＋通話の友達", "声を休めたあと", "1 回のうち 0 回", "—", "—", "—"],
  ]);
});

test("mixed voices are counted apart from single ones", () => {
  assert.equal(checkNote([group(["none"])]), "");
  assert.equal(
    checkNote([group(["me"], { right: 2, missed: 1 }), group(["friend"], { right: 4, wrong: 1 }), group(["me", "game"], { missed: 1 })]),
    "声が 1 つ：8 件のうち、合っていた 6・答えそこねた 1・よけいに答えた 1。 混ざっている：1 件のうち、合っていた 0・答えそこねた 1・よけいに答えた 0。",
  );
});

test("one record says what NEMU. did and how well she heard", () => {
  const row = { part: "talk", voice: null, points: 0.2, seconds: 2.04, pc: true, reading: false, call: true, did: "ignored", why: "not-for-nemu" };
  assert.equal(didText(row), "流した（話しかけたことばではなさそう）");
  assert.equal(didText({ did: "went-on" }), "読み上げを続けた");
  assert.equal(rowNote(row), "話の区切り・声の点数 —・ことばの点数 0.20・2.0 秒・PC の音あり・通話中");
  assert.equal(slipNote({ slips: null }), "");
  assert.equal(slipNote({ slips: [0, 5] }), "聞き取りは合っています");
  assert.equal(slipNote({ slips: [1, 8] }), "8 字のうち 1 字違う（13%）");
});

test("only a mixed record takes two labels", () => {
  assert.deepEqual(pressed([], "me", false), ["me"]);
  assert.deepEqual(pressed(["me"], "friend", false), ["friend"]);
  assert.deepEqual(pressed(["me"], "friend", true), ["me", "friend"]);
  assert.deepEqual(pressed(["me", "friend"], "me", true), ["friend"]);
  assert.deepEqual(pressed(["me"], "me", false), []);
});

test("the note says how voices are told apart now", () => {
  const limits = { voice_on: true, hail_on: true, words_on: true, voice: 0.36, words: 0.5, keep_words: true, keep_dropped: false, feel_on: true, send_voice: false, fill_on: true };
  assert.match(limitsNote({ limits, registered: null, call: true }), /声を登録するまでは.*通話中とみています/);
  assert.equal(limitsNote({ limits, registered: "2026-12-27T18:00:00+09:00", call: false }), "いまは、通話していないとみています。");
  assert.equal(limitsNote({ limits: { ...limits, voice_on: false, words_on: false }, registered: null, call: true }), "");
});

test("the tone of one voice is shown with how far it is from the usual", () => {
  assert.equal(toneNote(null), "");
  assert.equal(
    toneNote({ tone: [-32.14, 118.4, 4.26, 6], apart: [3.04, -1.2, 0.02, null] }),
    "声の調子：大きさ −32.1 dB（ふだんとの差 ＋3.0 dB）・高さ 118 Hz（ふだんとの差 −1.2 半音）・抑揚 4.3 半音（ふだんとの差 ±0.0 半音）・速さ 6.0 字/秒",
  );
  assert.equal(toneNote({ tone: [-30, null, null, null], apart: [null, null, null, null] }), "声の調子：大きさ −30.0 dB・高さ —・抑揚 —・速さ —");
  assert.match(usualNote(3, [null, null, null, null]), /あと 3 件/);
  assert.equal(usualNote(0, [-30.12, 118, 4, 6]), "いまのふだん：大きさ −30.1 dB・高さ 118 Hz・抑揚 4.0 半音・速さ 6.0 字/秒");
});

test("moods are compared by their distance from the usual, with a range only from five records", () => {
  assert.deepEqual(moodRows([
    { moods: ["tired"], count: 5, counts: [5, 4, 0, 0], tone: [[-40, -36, -30], [90, 101.6, 110], null, [3, 4, 5]], apart: [[-8, -5, 1], [-3, -1, 0], null, null] },
  ]), [["疲れている", "5 件", "−5.0 dB（−8.0〜＋1.0）\n−36.0 dB・5 件", "−1.0 半音\n102 Hz・4 件", "—", "差はまだ出せない\n4.0 字/秒"]]);
  assert.equal(moodRows([{ moods: ["tired", "laughing"], count: 1, counts: [0, 0, 0, 0], tone: [null, null, null, null], apart: [null, null, null, null] }])[0][0], "疲れている＋笑っている（前の印）");
});

test("each record says whether it sounded like talk, a laugh or a song, and marks are checked against it", () => {
  assert.equal(kindNote({ kind: "laugh", kinds: { talk: 0.1, laugh: 0.452, song: 0 } }), "見立て：笑い（話 0.10・笑い 0.45・歌 0.00）");
  assert.equal(kindNote({ kind: null }), "");
  assert.deepEqual(kindRows([
    { whose: "mine", marked: ["laugh"], seen: [1, 3, 0], agreed: 3 },
    { whose: "others", marked: ["talk", "song"], seen: [0, 0, 2], agreed: 2 },
  ]), [["あなたの声", "笑い", "話 1・笑い 3", "4 件のうち 3 件（75%）"], ["ほかの声", "話＋歌", "歌 2", "2 件のうち 2 件（100%）"]]);
  assert.match(kindModelNote({ ready: false, fetching: true, error: null }), /取っています/);
  assert.match(kindModelNote({ ready: false, fetching: false, error: "つながらない" }), /つながらない/);
  assert.equal(kindModelNote({ ready: false, fetching: false, error: null }), "");
  assert.match(kindModelNote({ ready: true, fetching: false, error: "読み込めない" }), /読み込めない/);
  assert.deepEqual([[false, false, null], [true, false, "読み込めない"], [true, true, null], [true, false, null]].map(([ready, fetching, error]) => needsKinds({ ready, fetching, error })), [true, true, false, false]);
});

test("a mood can be put on anyone's voice, even one that scored low", () => {
  const row = { part: "talk", label: "none", voice: 0.1, heard: null };
  assert.ok(canMood(row));
  assert.ok(canMood({ ...row, label: "friend" }));
  assert.ok(canMood({ ...row, voice: null }));
  for (const part of ["before", "after"]) assert.ok(!canMood({ ...row, part }));
});

test("a mood on a voice nobody claimed says how to compare its numbers", () => {
  assert.match(mineNote({ mood: "singing", label: "none", heard: null }), /「ほかに話した」も押すと/);
  for (const row of [{ label: "none", heard: null }, { mood: "singing", label: "game", heard: null }, { mood: "singing", label: "none", heard: {} }]) assert.equal(mineNote(row), "");
});

test("the two transcriptions are compared only where the right words are known", () => {
  assert.equal(againstNote([[0, 0], [0, 0]]), "");
  assert.equal(againstNote([[4, 2], [0, 0]]), "もう 1 回の聞き取りと食い違った記録：4 件のうち聞き違い 2 件（50%）。同じだった記録：0 件。");
});

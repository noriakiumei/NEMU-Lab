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

const saved = new Map();
globalThis.localStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, String(v)), removeItem: (k) => saved.delete(k) };
globalThis.window ??= Object.assign(new EventTarget(), { setTimeout, clearTimeout });

const { setImprovements, IMPROVEMENTS, IMPROVEMENT_AREAS, improved, readImprovements, readStartPlace } = await vite.ssrLoadModule("/src/improvements.ts");
const { Bubble, bubbleMs, HOLD_MS } = await vite.ssrLoadModule("/src/bubble.ts");
const { fold, matches } = await vite.ssrLoadModule("/src/search-text.ts");
const { onDelete, DOUBLE_MS } = await vite.ssrLoadModule("/src/ask-twice.ts");
const { voiceConfig, isNight } = await vite.ssrLoadModule("/src/voice.ts");
const { mergeRoutines } = await vite.ssrLoadModule("/src/routine-merge.ts");
const { readTextSize, nextTextSize } = await vite.ssrLoadModule("/src/chat-keys.ts");
const { looksLikeMoney } = await vite.ssrLoadModule("/src/dollar-text.ts");
const { routineNote } = await vite.ssrLoadModule("/src/routine-next.ts");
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

test("a draft with what was seen stays only while the app is open", () => {
  const kept = new Map();
  const store = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: (k) => kept.delete(k) };
  const drafts = new Drafts("d", store);
  drafts.set("nelka", "ふつうの書きかけ");
  drafts.hold("nemu");
  drafts.set("nemu", "めじるし-9731 を保存して");
  assert.equal(drafts.get("nemu"), "めじるし-9731 を保存して");
  drafts.set("nelka", "書き足した");
  assert.doesNotMatch(kept.get("d"), /めじるし/);
  assert.match(kept.get("d"), /書き足した/);
  drafts.set("nemu", "");
  drafts.set("nemu", "次の書きかけ");
  assert.match(kept.get("d"), /次の書きかけ/);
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

/** 押せるだけの、にせもののボタン */
function fakeButton(text) {
  const button = Object.assign(new EventTarget(), { childNodes: [text], label: "x", getAttribute: () => button.label, setAttribute: (_, v) => (button.label = v), replaceChildren: (...n) => (button.childNodes = n) });
  Object.defineProperty(button, "textContent", { get: () => button.childNodes.join(""), set: (v) => (button.childNodes = [v]) });
  return button;
}

test("消すボタン：オフは 1 回で実行。オンは押し直すまで実行せず、ダブルクリックでは実行しない", async () => {
  let done = 0;
  const button = fakeButton("消す");
  onDelete(button, () => done++);
  const press = () => button.dispatchEvent(new Event("click"));
  press();
  assert.equal(done, 1);
  setImprovements(["ask-before-delete"]);
  press();
  assert.equal(button.textContent, "本当に？");
  press();
  assert.equal(done, 1);
  await new Promise((r) => setTimeout(r, DOUBLE_MS + 50));
  press();
  assert.equal(done, 2);
  assert.equal(button.textContent, "消す");
  setImprovements([]);
});

test("夜の声：オフは設定の音量のまま。オンは夜だけ半分", () => {
  assert.deepEqual([21, 22, 0, 6, 7].map((h) => isNight(h)), [false, true, true, true, false]);
  assert.equal(voiceConfig().volume, 1);
  setImprovements(["night-voice"]);
  assert.equal(voiceConfig().volume, isNight() ? 0.5 : 1);
  setImprovements([]);
});

test("ルーティン：ほかの PC の変更と、こちらで直した分の、両方が残る", () => {
  const r = (id, ask) => ({ id, ask });
  const base = [r("a", "1"), r("b", "1"), r("c", "1"), r("d", "1")];
  const mine = [r("a", "こちら"), r("b", "1"), r("d", "1"), r("new", "足した")]; // a を直し、c を消し、new を足した
  const theirs = [r("a", "1"), r("b", "向こう"), r("c", "1"), r("far", "向こうで足した")]; // b を直し、d を消し、far を足した
  const b = mine[1];
  const merged = mergeRoutines(base, mine, theirs);
  assert.deepEqual(merged, [r("a", "こちら"), r("b", "向こう"), r("far", "向こうで足した"), r("new", "足した")]);
  // 画面の行が直しているオブジェクトのまま
  assert.equal(merged[1], b);
  // 向こうで消したものを、こちらで直していたら残す。同じものを両方で直したら、こちら
  assert.deepEqual(mergeRoutines([r("a", "1")], [r("a", "2")], []), [r("a", "2")]);
  assert.deepEqual(mergeRoutines([r("a", "1")], [r("a", "2")], [r("a", "3")]), [r("a", "2")]);
  // こちらで消したものを、向こうで直していたら残す
  assert.deepEqual(mergeRoutines([r("a", "1")], [], [r("a", "3")]), [r("a", "3")]);
});

test("文字の大きさは 80〜200% の 10% きざみで、読めない値はふだんの大きさ", () => {
  for (const [text, size] of [[null, 100], ["", 100], ["あ", 100], ["20", 80], ["999", 200], ["124", 120]]) assert.equal(readTextSize(text), size, String(text));
  assert.equal(nextTextSize(";", 100), 110);
  assert.equal(nextTextSize("+", 200), 200);
  assert.equal(nextTextSize("-", 80), 80);
  assert.equal(nextTextSize("0", 170), 100);
  assert.equal(nextTextSize("a", 100), null);
});

test("吹き出しは、重ねているあいだ残り、離すか 30 秒で消える。重ねていなければ、いままでどおり", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const real = [window.setTimeout, window.clearTimeout];
  Object.assign(window, { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout });
  const tick = (ms) => {
    for (let i = 0; i < ms; i += 100) {
      now += 100;
      t.mock.timers.tick(100);
    }
  };
  let held = false;
  const ends = [];
  const bubble = new Bubble({ hidden: true, textContent: "" }, () => held);
  const say = () => bubble.show("やあ", (cut) => ends.push(cut));
  say();
  tick(1500);
  assert.equal(bubble.shown, false);
  held = true;
  say();
  tick(10_000);
  assert.equal(bubble.shown, true);
  held = false;
  tick(400);
  assert.equal(bubble.shown, false);
  held = true;
  say();
  tick(HOLD_MS + 500);
  assert.equal(bubble.shown, false);
  assert.deepEqual(ends, [false, false, false]);
  Object.assign(window, { setTimeout: real[0], clearTimeout: real[1] });
});

test("前にいたところは 0〜1 だけを使い、読めなければ使わない", () => {
  for (const [text, place] of [[null, null], ["", null], ["あ", null], ["1.4", null], ["-1", null], ["0", 0], ["0.25", 0.25]]) assert.equal(readStartPlace(text), place, String(text));
});

test("金額の $ だけを、数式から外す", () => {
  const money = (whole) => {
    const found = /\$([^$]+)\$/.exec(whole);
    return looksLikeMoney(found[1], whole, found.index);
  };
  for (const text of ["$5〜$10 くらい", "5$と10$", "$5は安い、$高い"]) assert.equal(money(text), true, text);
  for (const text of ["$x^2$", "$2x$ を足す", "$速さ = 距離 / 時間$", "$5\\text{ 個}$", "値は $3$ です", "$3$ と 4"]) assert.equal(money(text), false, text);
});

test("ルーティンの次に動くとき：過ぎていれば明日。オフ・空なら理由", () => {
  const now = new Date(2026, 11, 26, 9, 0);
  const daily = (time, more) => routineNote({ on: true, when: { kind: "daily", time }, ask: "おはよう", ...more }, now);
  assert.equal(daily("09:05"), "次は今日の 9:05 です");
  assert.equal(daily("09:00"), "次は明日の 9:00 です");
  assert.match(daily("09:05", { on: false }), /オフ/);
  assert.match(daily("09:05", { ask: " " }), /空/);
  assert.equal(daily("", {}), "");
  assert.equal(routineNote({ on: true, when: { kind: "quiet" }, ask: "話題" }, now), "");
});

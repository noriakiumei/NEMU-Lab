// この PC で声を作るところの設定（NEMU-Lab #12）：バックエンドに渡す形と、設定の画面の知らせ
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const saved = new Map();
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
  getItem: (key) => saved.get(key) ?? null,
  setItem: (key, value) => saved.set(key, String(value)),
  removeItem: (key) => saved.delete(key),
} });
const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());
const { VOICE_REST_KEY, voiceRestMinutes, engineNote, voiceConfig, patternTime, VOICE_ENGINE_KEY, VOICE_LOCAL_ONLY_KEY, VOICE_KEYS, VOICE_PATTERN_KEY, VOICE_PATTERNS, patternNote, voicePattern } =
  await vite.ssrLoadModule("/src/voice.ts");

// The second voice (NEMU._voice_2) is the one the switching is checked with.
const SECOND = VOICE_PATTERNS[1];
const withSecond = (run) => run;

test("the voice pattern is the first one until another is chosen, and an unknown one too", withSecond(() => {
  saved.clear();
  assert.equal(voicePattern(), "original");
  assert.equal("pattern" in voiceConfig(), false); // the same message as before for those who never chose
  localStorage.setItem(VOICE_PATTERN_KEY, "voice2");
  assert.equal(voiceConfig().pattern, "voice2");
  localStorage.setItem(VOICE_PATTERN_KEY, "a voice of a newer version");
  assert.equal(voicePattern(), "original");
  assert.ok(VOICE_KEYS.includes(VOICE_PATTERN_KEY));
}));

test("the settings list the same voices as the worker", async () => {
  const { readFile } = await import("node:fs/promises");
  const worker = await readFile(new URL("../src-tauri/voice/patterns.py", import.meta.url), "utf8");
  for (const { id, name } of VOICE_PATTERNS) {
    assert.ok(id === "original" ? worker.includes('DEFAULT = "original"') : worker.includes(`Pattern("${id}", "${name}"`), id);
    assert.ok(worker.includes(`"${name}"`), name);
  }
  assert.equal(VOICE_PATTERNS.length, [...worker.matchAll(/^ {8}Pattern\(/gm)].length);
});

test("the note under the voice pattern says why a voice cannot be used and how to go back", withSecond(() => {
  assert.match(patternNote("original", null, "speechcpp"), /いまの声は NEMU\._voice_1 です/);
  assert.match(patternNote("voice2", null, "speechcpp"), /いまの声は NEMU\._voice_2 です/);
  assert.match(patternNote("voice2", { id: "voice2", state: "preparing" }, "speechcpp"), /用意しています/);
  assert.match(patternNote("voice2", { id: "voice2", state: "ready" }, "speechcpp"), /いま使えます/);
  assert.match(patternNote("voice2", { id: "voice2", state: "failed", reason: "start" }, "speechcpp"), /用意できませんでした。NEMU\._voice_1を選ぶと/);
  assert.match(patternNote("voice2", null, "irodori"), /speech.cpp でだけ作れます/);
  assert.match(patternNote("voice2", { id: "voice2", state: "failed", reason: "engine" }, "speechcpp"), /speech.cpp でだけ作れます/);
}));

test("nothing saved means auto, and ElevenLabs stays as it was set", () => {
  saved.clear();
  assert.deepEqual(voiceConfig(), { type: "configure", enabled: true, volume: 1, localOnly: false });
});

test("the chosen engine and local only go to the backend", () => {
  saved.clear();
  localStorage.setItem(VOICE_ENGINE_KEY, "irodori");
  localStorage.setItem(VOICE_LOCAL_ONLY_KEY, "on");
  assert.deepEqual(voiceConfig(), { type: "configure", enabled: true, volume: 1, engine: "irodori", localOnly: true });
  localStorage.setItem(VOICE_ENGINE_KEY, "something else");
  assert.equal(voiceConfig().engine, undefined);
  assert.ok(VOICE_KEYS.includes(VOICE_ENGINE_KEY) && VOICE_KEYS.includes(VOICE_LOCAL_ONLY_KEY));
});

test("the note says which engine reads, also when the chosen one is not installed", () => {
  const both = { speechcpp: true, irodori: true, auto: "speechcpp" };
  assert.equal(engineNote(undefined, both), "いまは speech.cpp で作ります。");
  assert.equal(engineNote("irodori", both), "Irodori で作ります。次の返事から変わります。");
  const old = { speechcpp: false, irodori: true, auto: "irodori" };
  assert.equal(engineNote("speechcpp", old), "speech.cpp はこの PC に入っていないので、Irodori で作ります。");
  assert.equal(engineNote(undefined, { speechcpp: false, irodori: false, auto: null }), "この PC には、どちらも入っていません。");
});

test("each voice has a name, its character and a time that is only written when it was measured", () => {
  assert.deepEqual(VOICE_PATTERNS.map((pattern) => pattern.name), ["NEMU._voice_1", "NEMU._voice_2", "NEMU._voice_3"]);
  assert.equal(VOICE_PATTERNS[0].id, "original"); // the id those who chose before have saved
  for (const pattern of VOICE_PATTERNS) assert.ok(pattern.note.length > 10, pattern.id);
  assert.equal(patternTime({ time: "" }), "応答時間の目安：まだ測っていません");
  assert.match(patternTime({ time: "話しはじめるまで 約 0.6 秒" }), /^応答時間の目安：話しはじめるまで 約 0\.6 秒$/);
});

test("the voice model is kept until a quiet time is chosen, and only the listed minutes are taken", () => {
  saved.clear();
  assert.equal(voiceRestMinutes(), null);
  assert.equal("restMinutes" in voiceConfig(), false); // the same message as before for those who never chose
  localStorage.setItem(VOICE_REST_KEY, "10");
  assert.equal(voiceConfig().restMinutes, 10);
  for (const text of ["", "0", "7", "abc", "-10"]) assert.equal(voiceRestMinutes(text), null);
  assert.ok(VOICE_KEYS.includes(VOICE_REST_KEY));
});

test("the bubbles on the desktop ask for a voice, pats not one after another", async () => {
  const { sayBubble, VOICE_ON_KEY } = await vite.ssrLoadModule("/src/voice.ts");
  const asked = [];
  globalThis.isTauri = true;
  globalThis.window = globalThis;
  globalThis.__TAURI_INTERNALS__ = { invoke: async (_command, { request }) => void asked.push(request) };
  try {
    saved.clear();
    sayBubble("うまくいかなかった…", "sad");
    sayBubble("つぎの知らせ。", "happy", "more");
    sayBubble("！", "surprised"); // nothing to read
    sayBubble("えへへ", "relaxed", "light", 100_000);
    sayBubble("くすぐったい", "relaxed", "light", 105_000); // too soon after the last pat
    sayBubble("いたっ！", "surprised", "light", 109_000);
    localStorage.setItem(VOICE_ON_KEY, "off");
    sayBubble("声はオフ。");
    await new Promise((done) => setTimeout(done, 20));
    assert.deepEqual(asked.map(({ text, style, queue }) => [text, style, queue]), [
      ["うまくいかなかった…", "awkward", "next"],
      ["つぎの知らせ。", "happy", "more"],
      ["えへへ", "sleepy", "light"],
      ["いたっ！", "happy", "light"],
    ]);
  } finally {
    saved.clear();
    delete globalThis.isTauri;
    delete globalThis.window;
    delete globalThis.__TAURI_INTERNALS__;
  }
});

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
const { engineNote, voiceConfig, VOICE_ENGINE_KEY, VOICE_LOCAL_ONLY_KEY, VOICE_KEYS } = await vite.ssrLoadModule("/src/voice.ts");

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

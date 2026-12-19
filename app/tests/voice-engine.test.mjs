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
const { engineNote, voiceConfig, VOICE_ENGINE_KEY, VOICE_LOCAL_ONLY_KEY, VOICE_KEYS, VOICE_PATTERN_KEY, VOICE_PATTERNS, patternNote, voicePattern } =
  await vite.ssrLoadModule("/src/voice.ts");

// The app has one voice for now: a second one of the tests' own keeps the switching checked.
const SECOND = { id: "presentation", name: "試験の声", short: "パターン2", note: "この PC だけで作ります。" };
const withSecond = (run) => () => {
  VOICE_PATTERNS.push(SECOND);
  try {
    run();
  } finally {
    VOICE_PATTERNS.pop();
  }
};

test("the voice pattern is the first one until another is chosen, and an unknown one too", withSecond(() => {
  saved.clear();
  assert.equal(voicePattern(), "original");
  assert.equal("pattern" in voiceConfig(), false); // the same message as before for those who never chose
  localStorage.setItem(VOICE_PATTERN_KEY, "presentation");
  assert.equal(voiceConfig().pattern, "presentation");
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
  assert.match(patternNote("original", null, "speechcpp"), /これまでの声/);
  assert.match(patternNote("presentation", null, "speechcpp"), /この PC だけで作り/);
  assert.match(patternNote("presentation", { id: "presentation", state: "preparing" }, "speechcpp"), /用意しています/);
  assert.match(patternNote("presentation", { id: "presentation", state: "ready" }, "speechcpp"), /いま使えます/);
  assert.match(patternNote("presentation", { id: "presentation", state: "failed", reason: "start" }, "speechcpp"), /用意できませんでした。パターン1を選ぶと/);
  assert.match(patternNote("presentation", null, "irodori"), /speech.cpp でだけ作れます/);
  assert.match(patternNote("presentation", { id: "presentation", state: "failed", reason: "engine" }, "speechcpp"), /speech.cpp でだけ作れます/);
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

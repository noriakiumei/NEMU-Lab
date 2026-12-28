import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());
const { Hum, HUMS, HUM_GAP, HUM_VOICES } = await vite.ssrLoadModule("/src/hum.ts");

function make() {
  const log = [];
  const stage = { on: true, music: false, sounding: false, show: (text) => log.push(`show:${text}`), hide: () => log.push("hide") };
  const voice = { isReady: true, isNight: false, ready: () => voice.isReady, night: () => voice.isNight, say: (text) => log.push(`say:${text}`), stop: () => log.push("stop") };
  const hum = new Hum(stage, voice);
  const run = (seconds) => { for (let t = 0; t < seconds; t += 0.1) hum.tick(0.1); };
  return { hum, stage, voice, log, run };
}

test("録音・ことば・長さが、声のワーカーの一覧とそろっている", () => {
  const folder = new URL("../src-tauri/voice/", import.meta.url);
  const rows = JSON.parse(readFileSync(new URL("presets.json", folder), "utf8")).filter((row) => row.voices);
  assert.deepEqual(rows.map((row) => row.text), HUMS.map((hum) => hum.text));
  assert.equal(new Set(HUMS.map((hum) => hum.text)).size, HUMS.length);
  for (const [i, row] of rows.entries()) {
    assert.deepEqual(row.voices, HUM_VOICES);
    assert.ok(existsSync(new URL(row.file, folder)));
    const wave = readFileSync(new URL(row.file, folder));
    assert.ok(Math.abs((wave.length - 44) / wave.readUInt32LE(28) - HUMS[i].seconds) < 0.1, row.file);
  }
});

test("鳴り終わったら終わる。続けて同じ鼻歌を選ばない", () => {
  const { hum, stage, log, run } = make();
  let last = "";
  for (let i = 0; i < 30; i++) {
    assert.equal(hum.start(), true);
    assert.equal(hum.start(), false, "重ねて始めない");
    const text = log.at(-1);
    assert.notEqual(text, last);
    last = text;
    run(1);
    stage.sounding = true;
    run(3);
    assert.equal(hum.active, true);
    stage.sounding = false;
    run(0.2);
    assert.equal(hum.active, false);
  }
  assert.ok(!log.includes("stop"));
});

test("設定がオフ・鼻歌のない声・曲が流れているときは、口ずさまず、わけを返す", () => {
  const { hum, stage, voice } = make();
  stage.on = false;
  assert.equal(hum.why, "humOff");
  stage.on = true;
  voice.isReady = false;
  assert.equal(hum.why, "noHumVoice");
  voice.isReady = true;
  stage.music = true;
  assert.equal(hum.why, "humMusic");
  assert.equal(hum.start(), false);
});

test("自分からは、夜と、口ずさんだばかりのときは、しない。頼まれたら夜でもできる", () => {
  const { hum, voice, run } = make();
  assert.equal(hum.mayStart, true);
  voice.isNight = true;
  assert.equal(hum.mayStart, false);
  assert.equal(hum.start(), true);
  hum.stop();
  voice.isNight = false;
  assert.equal(hum.mayStart, false);
  run(HUM_GAP + 1);
  assert.equal(hum.mayStart, true);
});

test("曲が鳴り始めた・オフにした・音が出ないときは、途中でもやめる", () => {
  for (const change of [(m) => (m.stage.music = true), (m) => (m.stage.on = false), (m) => m.run(5)]) {
    const m = make();
    m.hum.start();
    change(m);
    m.run(0.2);
    assert.equal(m.hum.active, false);
    assert.deepEqual(m.log.slice(-2), ["stop", "hide"]);
  }
});

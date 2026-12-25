import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const vite = await createServer({ root: fileURLToPath(new URL("../", import.meta.url)), configFile: false, server: { middlewareMode: true, ws: false }, appType: "custom" });
after(() => vite.close());
const { needsSetup, setupNote, setupShare } = await vite.ssrLoadModule("/src/voice-setup.ts");

const MB = 1024 ** 2;
const setup = (over = {}, items = {}) => ({
  place: "C:\\speech", running: null, placing: false, error: null, ...over,
  items: [
    { id: "speech", name: "道具", license: "MIT", sources: ["https://a.example"], size: 20 * MB, ready: false, got: 0, ...items.speech },
    { id: "model", name: "モデル", license: "MIT", sources: ["https://b.example"], size: 1000 * MB, ready: false, got: 0, ...items.model },
  ],
});

test("the card is there only while something is missing or being installed", () => {
  assert.equal(needsSetup(null), false);
  assert.equal(needsSetup(setup()), true);
  assert.equal(needsSetup(setup({}, { speech: { ready: true }, model: { ready: true } })), false);
  assert.equal(needsSetup(setup({ running: "model" }, { speech: { ready: true }, model: { ready: true } })), true);
});

test("the note says where it goes, how far it is, and why it stopped", () => {
  assert.match(setupNote(setup()), /置き場所：C:\\speech/);
  const going = setup({ running: "model" }, { speech: { ready: true }, model: { got: 250 * MB } });
  assert.equal(setupNote(going), "取っています… 250 MB / 1000 MB");
  assert.equal(setupShare(going), 0.25);
  assert.match(setupNote(setup({ running: "model" }, { model: { got: 1000 * MB } })), /モデルの中身を確かめています/);
  assert.match(setupNote(setup({ running: "speech", placing: true })), /道具を展開しています/);
  assert.match(setupNote(setup({ error: "つながらない" })), /続きから入れます。（つながらない）/);
});

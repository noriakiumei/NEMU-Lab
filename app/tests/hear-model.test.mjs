import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const vite = await createServer({ root: fileURLToPath(new URL("../", import.meta.url)), configFile: false, server: { middlewareMode: true, ws: false }, appType: "custom" });
after(() => vite.close());
const { modelNote } = await vite.ssrLoadModule("/src/hear-model.ts");

const MB = 1024 ** 2;
const state = (over = {}, big = {}) => ({
  active: "small", running: null, loading: false, error: null, ...over,
  models: [
    { id: "small", name: "小", note: "軽い。", license: "Apache-2.0", source: "https://a.example", size: 150 * MB, ready: true, got: 150 * MB },
    { id: "big", name: "大", note: "正しい。", license: "Apache-2.0", source: "https://b.example", size: 900 * MB, ready: false, got: 0, ...big },
  ],
});

test("the note says what the model is, and where it comes from while it is not here", () => {
  assert.equal(modelNote(state(), "small"), "軽い。");
  assert.equal(modelNote(state(), "big"), "正しい。 まだ入っていません。ライセンス：Apache-2.0・配布元：https://b.example");
  assert.equal(modelNote(state(), "unknown"), "");
});

test("the note says how far the switch is, and why it failed", () => {
  assert.match(modelNote(state({ running: "big" }, { got: 300 * MB }), "big"), /^取っています… 300 MB \/ 900 MB。終わるまでは、いまのモデル/);
  assert.match(modelNote(state({ running: "big" }, { got: 900 * MB }), "big"), /確かめています/);
  assert.match(modelNote(state({ running: "big", loading: true }, { ready: true, got: 900 * MB }), "big"), /読み込んでいます/);
  assert.match(modelNote(state({ error: "つながらない" }), "big"), /^替えられませんでした。（つながらない） 正しい。/);
});

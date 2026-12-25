import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const vite = await createServer({ root: fileURLToPath(new URL("../", import.meta.url)), configFile: false, server: { middlewareMode: true, ws: false }, appType: "custom" });
after(() => vite.close());
const { noticeQuiet, quietNote } = await vite.ssrLoadModule("/src/voice-quiet.ts");

test("a muted or zero volume of Windows is told in one line", () => {
  assert.match(quietNote("muted"), /ミュートを外して/);
  assert.match(quietNote("zero"), /音量を上げて/);
  assert.equal(quietNote(null), "");
});

test("the line comes under the pressed row, is looked at again by one timer, and goes away", async () => {
  let answer = "muted";
  const timers = new Map();
  let count = 0;
  const note = { setAttribute() {}, textContent: "", remove: () => { row.nextElementSibling = null; } };
  const row = { nextElementSibling: null, after: (element) => { row.nextElementSibling = element; } };
  globalThis.isTauri = true;
  globalThis.document = { createElement: () => note };
  globalThis.window = {
    __TAURI_INTERNALS__: { invoke: async () => { if (answer === "error") throw new Error("no device"); return answer; } },
    setTimeout: (run) => { timers.set(++count, run); return count; },
    clearTimeout: (id) => timers.delete(id),
  };
  // 読めないとき・聞こえるときは、何も足さない
  for (answer of ["error", null]) {
    await noticeQuiet(row);
    assert.deepEqual([row.nextElementSibling, timers.size], [null, 0]);
  }
  answer = "muted";
  await Promise.all([noticeQuiet(row), noticeQuiet(row)]);
  assert.equal(row.nextElementSibling, note);
  assert.equal(note.textContent, quietNote("muted"));
  assert.equal(timers.size, 1);
  answer = null;
  const [[id, again]] = timers;
  timers.delete(id);
  again();
  await new Promise((done) => setImmediate(done));
  assert.deepEqual([row.nextElementSibling, timers.size], [null, 0]);
});

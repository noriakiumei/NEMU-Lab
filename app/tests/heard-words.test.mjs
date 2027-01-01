import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const vite = await createServer({ root: fileURLToPath(new URL("../", import.meta.url)), configFile: false, server: { middlewareMode: true, ws: false }, appType: "custom" });
after(() => vite.close());
const { LONGEST, tail, watchHeardWords } = await vite.ssrLoadModule("/src/heard-words.ts");

test("words appear while talking, stay a moment after the end, and go away", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const element = { hidden: true, textContent: "" };
  const show = await watchHeardWords(element, 2000);
  show({ text: "ネム、今日は", done: false });
  assert.deepEqual(element, { hidden: false, textContent: "ネム、今日は…" });
  show({ text: "ネム、今日は寒いね。", done: true });
  assert.deepEqual(element, { hidden: false, textContent: "ネム、今日は寒いね。" });
  // 消える前に次を話しはじめたら、前の片づけで消えない
  t.mock.timers.tick(1500);
  show({ text: "あと", done: false });
  t.mock.timers.tick(5000);
  assert.equal(element.hidden, false);
  // YouTube の音だけだったときは、空で終わる
  show({ text: "", done: true });
  assert.equal(element.hidden, true);
});

test("in the chat, the words leave at once because they become a message", async () => {
  const element = { hidden: true, textContent: "" };
  const show = await watchHeardWords(element, 0);
  show({ text: "ねえ", done: false });
  assert.equal(element.hidden, false);
  show({ text: "ねえ、ネム。", done: true });
  assert.equal(element.hidden, true);
});

test("long talk keeps the newest part", () => {
  assert.equal(tail("短い"), "短い");
  const long = "あ".repeat(LONGEST) + "いま";
  assert.ok(tail(long).startsWith("…") && tail(long).endsWith("いま") && [...tail(long)].length === LONGEST + 1);
});

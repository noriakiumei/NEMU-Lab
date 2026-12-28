import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

// 触られたことへの返しの、体の側（src/touch.ts、決定 096）。何を選ぶかは Rust の試験（will/heed_tests.rs）で確かめる
const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());
const { Touch } = await vite.ssrLoadModule("/src/touch.ts");
const { PatClock } = await vite.ssrLoadModule("/src/actor/pat.ts");

const answer = (react, over = {}) => ({ react, words: null, again: 8, ...over });
function stand(answers, over = {}) {
  const asked = [];
  const did = [];
  const stage = {
    decides: true, ready: true, free: true,
    face: (emotion) => did.push(emotion),
    say: (words) => did.push(words),
    look: (head) => did.push(head ? "glance" : "eyes"),
    tilt: () => did.push("tilt"),
    leave: () => did.push("leave"),
    enough: () => did.push("enough"),
    ...over,
  };
  const touch = new Touch(async (seen) => {
    asked.push(seen);
    const next = answers.length > 1 ? answers.shift() : answers[0];
    return typeof next === "function" ? next() : next;
  }, stage, 30);
  return { touch, stage, asked, did };
}
const settle = () => new Promise(setImmediate);
async function pass(touch, seconds) {
  for (let t = 0; t < seconds; t += 0.5) {
    touch.tick(0.5);
    await settle();
  }
}

test("なでられ続けると、途中から返しが変わる。続いているあいだは 1 件", async () => {
  const { touch, asked, did } = stand([answer("usual"), answer("usual"), answer("enough", { words: "……もう、じゅうぶん" }), answer("away")]);
  touch.patBegan();
  assert.ok(touch.chatty, "選ぶまでは、いつものセリフ");
  await pass(touch, 10);
  assert.deepEqual(asked.map((seen) => seen.now), [null, "usual"]);
  assert.ok(touch.chatty);
  assert.deepEqual(did, []);
  await pass(touch, 8);
  assert.deepEqual(did, ["enough", "……もう、じゅうぶん"]);
  await pass(touch, 8);
  assert.ok(!did.includes("leave"), "手が離れるまで、離れない");
  touch.patEnded();
  assert.ok(!touch.chatty, "手が離れたあとも、いつものセリフは言わない");
  await pass(touch, 1);
  assert.equal(did.at(-1), "leave");
  touch.patBegan();
  assert.ok(touch.chatty, "次は、また選び直す");
});

test("見本の手・前のままでは、選ばずに、いつもの返し", async () => {
  const { touch, stage, asked } = stand([answer("mute")]);
  touch.patBegan(false);
  await pass(touch, 10);
  assert.ok(touch.chatty);
  stage.decides = false;
  touch.patBegan();
  touch.moved("spin");
  let usual = 0;
  await touch.clicked(() => usual++);
  await pass(touch, 10);
  assert.equal(usual, 1);
  assert.ok(touch.chatty);
  assert.equal(asked.length, 0);
});

test("クリックには必ず返す：選べない・遅いときは、いつもの返し", async () => {
  const { touch, did } = stand([answer("usual"), answer("glance"), null, () => new Promise(() => {}), () => Promise.reject(new Error("試験"))]);
  let usual = 0;
  const click = () => touch.clicked(() => usual++);
  await click();
  assert.equal(usual, 1);
  await click();
  assert.deepEqual([usual, did.at(-1)], [1, "glance"]);
  await click();
  await click();
  await click();
  assert.equal(usual, 4);
});

test("回された・運ばれたあとは、落ち着いてから返す。落ち着かなければ何もしない", async () => {
  const { touch, stage, asked, did } = stand([answer("tilt")]);
  stage.ready = false;
  touch.moved("spin");
  await pass(touch, 3);
  assert.equal(asked.length, 0);
  stage.ready = true;
  await pass(touch, 1);
  assert.deepEqual([asked[0].what, did], ["spin", ["tilt"]]);
  stage.ready = false;
  touch.moved("carry");
  await pass(touch, 8);
  stage.ready = true;
  await pass(touch, 2);
  assert.equal(asked.length, 1);
  touch.moved("carry");
  touch.stop();
  await pass(touch, 3);
  assert.equal(asked.length, 1, "やめてと言われたら、返さない");
});

test("もういい、と思ったら、とろけず、余韻も出さない。なで直せば元に戻る", () => {
  const clock = new PatClock();
  const events = [];
  clock.onEvent = (event) => events.push(event);
  const head = { x: 0, y: 0, r: 50 };
  let t = 0;
  const pat = (seconds) => {
    for (let i = 0; i < seconds * 60; i++) clock.update(1 / 60, { x: 35 * Math.sin((t += 1 / 60) * 8), y: 0 }, head, { x: 0, y: 200 }, 300, true);
  };
  const away = (seconds) => {
    for (let i = 0; i < seconds * 60; i++) clock.update(1 / 60, null, head, { x: 0, y: 200 }, 300, true);
  };
  pat(8);
  assert.ok(clock.motion.melt > 0.3);
  clock.enough();
  pat(5);
  assert.equal(clock.motion.mood, "enough");
  assert.ok(clock.motion.melt < 0.05);
  away(1);
  assert.equal(events.findLast((event) => event.type === "end").after, null);
  away(5);
  assert.equal(clock.motion, null);
  pat(3);
  assert.equal(clock.motion.mood, "smile");
  away(1);
  assert.notEqual(events.findLast((event) => event.type === "end").after, null);
});

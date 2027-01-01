import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Scene, Vector3 } from "three";
import { createServer } from "vite";

// 触られたことへの返しの、体の側（src/touch.ts、決定 098）。何を選ぶかは Rust の試験（will/heed_tests.rs）で確かめる
const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());
const { Touch } = await vite.ssrLoadModule("/src/touch.ts");
const { Actor } = await vite.ssrLoadModule("/src/actor.ts");
const { createPlaceholderBody } = await vite.ssrLoadModule("/src/characters/placeholder.ts");
const { PX_PER_METER } = await vite.ssrLoadModule("/src/stage.ts");
const { PatClock } = await vite.ssrLoadModule("/src/actor/pat.ts");

const answer = (react, over = {}) => ({ react, words: null, again: 8, ...over });
function stand(answers, over = {}) {
  const asked = [];
  const did = [];
  const missed = [];
  const stage = {
    decides: true, ready: true, free: true, call: false,
    calling: async () => stage.call,
    face: (emotion) => did.push(emotion),
    say: (words, over) => did.push(over ? `${words}（替えて）` : words) > 0,
    look: (head) => did.push(head ? "glance" : "eyes"),
    tilt: () => did.push("tilt"),
    leave: () => did.push("leave"),
    enough: (on) => did.push(on ? "enough" : "again"),
    missed: (answer) => missed.push(answer.id),
    ...over,
  };
  const touch = new Touch(async (seen) => {
    asked.push(seen);
    const next = answers.length > 1 ? answers.shift() : answers[0];
    return typeof next === "function" ? next() : next;
  }, stage, 30);
  return { touch, stage, asked, did, missed };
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

test("続けてクリックされて「もういい」なら、出ている吹き出しに替えて言う", async () => {
  const { touch, did } = stand([answer("enough", { words: "……はいはい、いるよ" })]);
  await touch.clicked(() => assert.fail("いつもの返しではない"));
  assert.ok(did.includes("……はいはい、いるよ（替えて）"));
});

test("答えを待つあいだに、ほかの指示が来た・いなくなったら、返さない", async () => {
  for (const leave of [(touch) => touch.cancel(), (touch) => touch.stop(), (_, stage) => (stage.decides = false)]) {
    let give;
    const { touch, stage, did } = stand([() => new Promise((done) => (give = done))]);
    const click = touch.clicked(() => did.push("！"));
    leave(touch, stage);
    give(answer("usual"));
    await click;
    assert.deepEqual(did, []);
  }
});

test("選べなかったとき、通話中なら声を出さない", async () => {
  const { touch, stage, did } = stand([null]);
  stage.call = true;
  await touch.clicked(() => assert.fail("声を出す"));
  assert.deepEqual(did, ["glance"]);
  touch.patBegan();
  await settle();
  assert.ok(!touch.chatty);
});

test("なでられている途中で止められたら、そのあとは黙っている", async () => {
  let give;
  const { touch, stage, asked, did } = stand([() => new Promise((done) => (give = done)), answer("usual")]);
  touch.patBegan();
  touch.stop();
  give(answer("enough", { words: "……もう、じゅうぶん" }));
  await pass(touch, 10);
  assert.deepEqual(did, [], "前に聞いた答えは使わない");
  assert.equal(asked.length, 1);
  assert.ok(!touch.chatty);
  touch.settings();
  assert.deepEqual(did, ["again"], "設定を変えたら、顔も戻す");
  stage.decides = false;
  assert.ok(touch.chatty, "前のままなら、いつものセリフ");
});

test("離れると決めたら、長くなでられても、手が離れてから離れる。なで直したらやめる", async () => {
  const { touch, did } = stand([answer("away"), answer("away"), answer("away"), answer("away"), answer("mute")]);
  touch.patBegan();
  await pass(touch, 20);
  touch.patEnded();
  await pass(touch, 1);
  assert.equal(did.at(-1), "leave");
  did.length = 0;
  touch.patBegan();
  await settle();
  touch.patEnded();
  touch.patBegan();
  await pass(touch, 3);
  touch.patEnded();
  await pass(touch, 6);
  assert.ok(!did.includes("leave"));
});

test("かまわれてすぐでも、カーソルと反対へ少し離れる。首をかしげるのは、動けるときだけ", async () => {
  const ground = { width: 1600, height: 900, floorY: 850, scene: new Scene(), clipInside() {}, toWorld: (x, y) => new Vector3(x / PX_PER_METER, (900 - y) / PX_PER_METER, 0) };
  const actor = new Actor(ground, createPlaceholderBody());
  const run = (seconds) => { for (let t = 0; t < seconds; t += 1 / 60) actor.update(1 / 60); };
  run(0.1);
  actor.placeAt(800);
  run(1);
  actor.setCursor({ x: actor.x + 40, y: 400 });
  actor.grab(actor.x, 700);
  actor.letGo();
  run(1);
  assert.equal(actor.scene, "together");
  const from = actor.x;
  actor.stepAway();
  run(4);
  assert.ok(actor.x < from - 60, `${from} → ${actor.x}`);

  const { touch, did } = stand([answer("tilt")], { free: false });
  touch.moved("spin");
  await pass(touch, 3);
  assert.deepEqual(did, []);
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

test("選んだのに見せられなかった返しは、そう知らせる", async () => {
  const { touch, did, missed } = stand([answer("tilt", { id: 5 })], { free: false });
  touch.moved("spin");
  await pass(touch, 4);
  assert.deepEqual([did, missed], [[], [5]]);
});

test("遅れて届いた答え・離れられなかった返しも、見せられなかったと知らせる", async () => {
  let reply;
  const late = stand([() => new Promise((done) => (reply = done))]);
  await late.touch.clicked(() => {});
  assert.deepEqual(late.missed, []);
  reply(answer("glance", { id: 6 }));
  await settle();
  assert.deepEqual([late.did, late.missed], [[], [6]]);

  for (const end of [(touch) => touch.cancel(), (touch) => pass(touch, 10)]) {
    const { touch, did, missed } = stand([answer("away", { id: 7 })], { free: false });
    touch.moved("spin");
    await pass(touch, 2);
    await end(touch);
    assert.ok(!did.includes("leave"));
    assert.deepEqual(missed, [7]);
  }
});

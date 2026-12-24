import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Scene, Vector3 } from "three";
import { createServer } from "vite";

// 実行：app/ で `node --test tests/scene.test.mjs`
// 待機の場面（src/actor/scene.ts）：使う人がかまっている・となりで PC を使っている・いない、で待機の動きを分ける
const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());

const { Actor } = await vite.ssrLoadModule("/src/actor.ts");
const { SceneClock, TOGETHER_FOR, BESIDE_FOR } = await vite.ssrLoadModule("/src/actor/scene.ts");
const { IdleClock } = await vite.ssrLoadModule("/src/idle.ts");
const { createPlaceholderBody } = await vite.ssrLoadModule("/src/characters/placeholder.ts");
const { PX_PER_METER } = await vite.ssrLoadModule("/src/stage.ts");

const DT = 1 / 30;
function makeActor() {
  const stage = {
    width: 1200, height: 900, floorY: 850, scene: new Scene(), clipInside() {},
    toWorld: (x, y) => new Vector3(x / PX_PER_METER, (900 - y) / PX_PER_METER, 0),
  };
  const actor = new Actor(stage, createPlaceholderBody());
  actor.update(DT);
  return actor;
}
const run = (actor, seconds, each = () => {}) => {
  for (let t = 0; t < seconds; t += DT) {
    each(t);
    actor.update(DT);
  }
};
/** 場面 scene で、待ち時間 idleFor から seconds 秒のあいだに選ばれた動き */
function acts(scene, idleFor, seconds) {
  const clock = new IdleClock();
  clock.scene = scene;
  clock.idleFor = idleFor;
  const all = createPlaceholderBody().idleActs;
  const seen = new Set();
  for (let t = 0; t < seconds; t += 0.1) {
    const m = clock.update(0.1, false, all);
    if (m) seen.add(m.act);
  }
  return seen;
}

test("場面は、かまっている → となりで使っている → いない の順に戻る", () => {
  const clock = new SceneClock();
  assert.equal(clock.now, "alone");
  clock.use();
  assert.equal(clock.now, "beside");
  clock.care();
  assert.equal(clock.now, "together");
  clock.update(TOGETHER_FOR);
  assert.equal(clock.now, "beside");
  clock.update(BESIDE_FOR - TOGETHER_FOR);
  assert.equal(clock.now, "alone");
});

test("かまっているあいだは、つまらなそうな動きをしない", () => {
  const seen = acts("together", 100, 600);
  assert.ok(seen.size >= 5);
  for (const act of ["yawn", "sigh", "phone", "doze", "nodOff", "gazeUp", "look"]) assert.ok(!seen.has(act), act);
});

test("となりで PC を使っているあいだは眠らない。いなくなったら眠る", () => {
  const seen = acts("beside", 170, 600);
  assert.ok(seen.has("phone"));
  assert.ok(!seen.has("doze") && !seen.has("nodOff"));
  assert.ok(acts("alone", 170, 60).has("nodOff"));
});

test("カーソルが近くを通っても、となりで使っているあいだは待機の動きを止めない。久しぶりなら気づく", () => {
  const actor = makeActor();
  const pass = (t) => actor.setCursor({ x: actor.x + 90 + 20 * Math.sin(t * 5), y: 700 });
  actor.userActive();
  actor.playIdle("phone");
  run(actor, 3, pass);
  assert.equal(actor.scene, "beside");
  assert.equal(actor.idleMotion?.act, "phone");
  const alone = makeActor();
  alone.playIdle("phone");
  run(alone, 1);
  alone.setCursor({ x: alone.x + 90, y: 700 });
  alone.setCursor({ x: alone.x + 100, y: 700 });
  run(alone, 0.2);
  assert.equal(alone.idleMotion?.act, "startle");
});

test("つかむ・チャットで話すと、かまっている場面になり、自分から歩きも座りもしない", () => {
  const grabbed = makeActor();
  grabbed.grab(grabbed.x, 700);
  grabbed.letGo();
  assert.equal(grabbed.scene, "together");
  assert.equal(grabbed.canStroll, false);
  const talked = makeActor();
  talked.sayReply("うん、いいよ", null, 2);
  const x = talked.x;
  run(talked, 100, (t) => { if (t % 10 < DT) talked.sayReply("うん", null, 1); });
  assert.equal(talked.scene, "together");
  assert.equal(talked.sitting, false);
  assert.equal(talked.x, x);
});

test("自分から話すひとことでは、かまっている場面にならない", () => {
  const actor = makeActor();
  actor.talking = true;
  run(actor, 2);
  assert.equal(actor.scene, "alone");
});

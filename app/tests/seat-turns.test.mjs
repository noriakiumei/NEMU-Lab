import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Scene, Vector3 } from "three";
import { createServer } from "vite";

// 実行：app/ で `node --test tests/seat-turns.test.mjs`
// 指示がないあいだに、自分から座ったり立ったりする（src/actor/sit.ts の SeatTurns）。カーソルが動いていても、する
const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());

const { Actor } = await vite.ssrLoadModule("/src/actor.ts");
const { SeatTurns, SIT_FOR, STAND_FOR, TURN_AFTER } = await vite.ssrLoadModule("/src/actor/sit.ts");
const { createPlaceholderBody } = await vite.ssrLoadModule("/src/characters/placeholder.ts");
const { createSlimeBody } = await vite.ssrLoadModule("/src/characters/slime.ts");
const { PX_PER_METER } = await vite.ssrLoadModule("/src/stage.ts");

const DT = 1 / 30;
/** 待機の動きの切れ目を待つ分（いちばん長い 12.3 秒の動きと、座る・立つ動き） */
const SLACK = 20;

function makeActor(body = createPlaceholderBody()) {
  const stage = {
    width: 1200,
    height: 900,
    floorY: 850,
    scene: new Scene(),
    clipInside() {},
    toWorld: (x, y) => new Vector3(x / PX_PER_METER, (900 - y) / PX_PER_METER, 0),
  };
  const actor = new Actor(stage, body);
  actor.update(DT);
  return actor;
}
/** seconds 秒進める。each は毎コマ呼ぶ。座る・立つが切り替わった時刻を返す */
function run(actor, seconds, each = () => {}) {
  const turns = [];
  let sitting = actor.sitting;
  for (let t = 0; t < seconds; t += DT) {
    each(t);
    actor.update(DT);
    if (actor.sitting !== sitting) turns.push({ t, sitting: (sitting = actor.sitting) });
  }
  return turns;
}

test("カーソルが近くで動きつづけていても、自分から座り、また立つ", () => {
  const actor = makeActor();
  const turns = run(actor, STAND_FOR[1] + SIT_FOR[1] + SLACK * 2, (t) =>
    actor.setCursor({ x: actor.x + 90 + 20 * Math.sin(t * 5), y: 700 }));
  assert.equal(turns[0]?.sitting, true);
  assert.ok(turns[0].t >= STAND_FOR[0] - 1 && turns[0].t <= STAND_FOR[1] + SLACK, `座るまで ${turns[0].t} 秒`);
  assert.equal(turns[1]?.sitting, false);
  assert.ok(turns[1].t - turns[0].t >= SIT_FOR[0], `立つまで ${turns[1].t - turns[0].t} 秒`);
});

test("自分から座っても、スマホや居眠りまでの待ち時間は 0 に戻らない", () => {
  const actor = makeActor();
  const turns = run(actor, STAND_FOR[1] + SLACK);
  assert.equal(turns[0]?.sitting, true);
  assert.ok(actor.idleSeconds > STAND_FOR[1], `待ち時間 ${actor.idleSeconds} 秒`);
});

test("指示・会話・考え中のあいだは座らず、終わってもすぐには座らない", () => {
  for (const [name, on, off] of [
    ["会話", (a) => (a.talking = true), (a) => (a.talking = false)],
    ["考え中", (a) => a.setState("thinking"), (a) => a.setState("idle")],
  ]) {
    const actor = makeActor();
    on(actor);
    assert.deepEqual(run(actor, STAND_FOR[1] + SLACK), [], name);
    off(actor);
    assert.deepEqual(run(actor, TURN_AFTER - 1), [], `${name}のあと`);
  }
});

test("動的待機アニメーションがオフなら、自分から座らない。座る形のない体も座らない", () => {
  const still = makeActor();
  still.setDynamicIdle(false);
  assert.deepEqual(run(still, STAND_FOR[1] + SLACK), []);
  assert.deepEqual(run(makeActor(createSlimeBody()), STAND_FOR[1] + SLACK), []);
});

test("眠っているあいだは立たない", () => {
  const actor = makeActor();
  actor.playIdle("doze");
  run(actor, 5);
  assert.equal(actor.idleMotion?.act, "doze");
  // 座っている時間がもう過ぎたことにする（眠るポーズは計算が重いので、待たずに確かめる）
  actor.seatTurns.left = 0;
  assert.deepEqual(run(actor, 5), []);
});

test("自分から座ったところからはよけるが、使う人が座らせたところからはよけない", () => {
  const own = makeActor();
  // 座ったら 3 秒で見る。決まった長さだけ進めると、早く座ったときに、もう立っていることがある
  for (let t = 0; !own.sitting && t < STAND_FOR[1] + SLACK; t += DT) own.update(DT);
  run(own, 3);
  assert.equal(own.sitting, true);
  assert.equal(own.canStepAside, true);
  assert.equal(own.canStroll, false);
  const placed = makeActor();
  placed.sit(true);
  run(placed, 3);
  assert.equal(placed.sitting, true);
  assert.equal(placed.canStepAside, false);
});

test("手で座らせる・立たせると、そこから数え直す", () => {
  const turns = new SeatTurns(() => 0);
  assert.equal(turns.update(STAND_FOR[0] - 1, false, true, true), false);
  assert.equal(turns.update(2, true, true, true), false);
  assert.equal(turns.update(SIT_FOR[0], true, true, false), false, "切れ目でなければ待つ");
  assert.equal(turns.update(0, true, true, true), true);
});

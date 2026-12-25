import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Scene, Vector3 } from "three";
import { createServer } from "vite";

// 実行：app/ で `node --test tests/taskbar-over.test.mjs`
// スタートを開くなどでタスクバーが体より前に出ているあいだは、脚が隠れないように立ち、もとに戻ったら座り直す
const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());

const { Actor } = await vite.ssrLoadModule("/src/actor.ts");
const { createPlaceholderBody } = await vite.ssrLoadModule("/src/characters/placeholder.ts");
const { PX_PER_METER } = await vite.ssrLoadModule("/src/stage.ts");

const DT = 1 / 30;
const WINDOW = { id: 7, left: 200, right: 1000, y: 500, bottom: 800 };

function makeActor() {
  const stage = {
    width: 1200,
    height: 900,
    floorY: 850,
    scene: new Scene(),
    clipInside() {},
    toWorld: (x, y) => new Vector3(x / PX_PER_METER, (900 - y) / PX_PER_METER, 0),
  };
  const actor = new Actor(stage, createPlaceholderBody());
  // 自分から歩く・座るのが、たまたま重ならないように
  actor.setDynamicIdle(false);
  actor.update(DT);
  return actor;
}
function run(actor, seconds) {
  for (let t = 0; t < seconds; t += DT) actor.update(DT);
}
function seated() {
  const actor = makeActor();
  actor.sit(true);
  run(actor, 3);
  assert.equal(actor.sitting, true);
  return actor;
}

test("タスクバーが前に出たら立ち、出ているあいだは立ったまま、戻ったら同じところに座り直す", () => {
  const actor = seated();
  const x = actor.x;
  actor.setTaskbarOver(true);
  run(actor, 2);
  assert.equal(actor.sitting, false);
  run(actor, 10);
  assert.equal(actor.sitting, false);
  actor.setTaskbarOver(false);
  run(actor, 4);
  assert.equal(actor.sitting, true);
  assert.ok(Math.abs(actor.x - x) < 1);
});

test("出ているあいだに「座る」と頼まれたら、戻ってから座る", () => {
  const actor = makeActor();
  actor.setTaskbarOver(true);
  actor.sit(true);
  run(actor, 5);
  assert.equal(actor.sitting, false);
  actor.setTaskbarOver(false);
  run(actor, 4);
  assert.equal(actor.sitting, true);
});

test("出ているあいだに「立ち上がる」と頼まれたら、戻っても座らない", () => {
  const actor = seated();
  actor.setTaskbarOver(true);
  run(actor, 3);
  actor.sit(false);
  actor.setTaskbarOver(false);
  run(actor, 5);
  assert.equal(actor.sitting, false);
});

test("ウィンドウのふちに腰かけているときは、立たない", () => {
  const actor = makeActor();
  actor.setLedges([WINDOW]);
  actor.moveTo(600, WINDOW.y);
  run(actor, 8);
  assert.equal(actor.groundY, WINDOW.y);
  actor.sit(true);
  run(actor, 3);
  assert.equal(actor.sitting, true);
  actor.setTaskbarOver(true);
  run(actor, 5);
  assert.equal(actor.sitting, true);
});

test("立っているときは、何も変わらない", () => {
  const actor = makeActor();
  actor.setTaskbarOver(true);
  run(actor, 3);
  actor.setTaskbarOver(false);
  run(actor, 5);
  assert.equal(actor.sitting, false);
});

/** 座っているときにタスクバーが前に出て、立ったところ */
function waiting() {
  const actor = seated();
  actor.setTaskbarOver(true);
  run(actor, 3);
  assert.equal(actor.sitting, false);
  return actor;
}
function clear(actor, seconds = 6) {
  actor.setTaskbarOver(false);
  run(actor, seconds);
}

test("出ているあいだに別の場所へ歩かせたら、もとの席へ戻らない", () => {
  const actor = waiting();
  actor.walkTo(actor.x - 250);
  run(actor, 8);
  const x = actor.x;
  clear(actor);
  assert.equal(actor.sitting, false);
  assert.ok(Math.abs(actor.x - x) < 1);
});

test("つかんで動かしたら戻らず、クリックしただけなら座り直す", () => {
  const moved = waiting();
  moved.grab(moved.x, 800);
  moved.dragTo(moved.x - 200, 700);
  moved.letGo();
  clear(moved);
  assert.equal(moved.sitting, false);
  const clicked = waiting();
  clicked.grab(clicked.x, 800);
  run(clicked, 0.1);
  assert.equal(clicked.letGo(), false);
  clear(clicked);
  assert.equal(clicked.sitting, true);
});

test("追いかけている途中で「座る」と頼まれたら、追いかけをやめ、戻ってから座る", () => {
  const actor = makeActor();
  actor.setTaskbarOver(true);
  actor.setFollow("chase");
  actor.sit(true);
  run(actor, 2);
  assert.equal(actor.sitting, false);
  clear(actor);
  assert.equal(actor.sitting, true);
});

test("作業中に出て戻ったら、作業が終わってから座り直す", () => {
  const actor = seated();
  actor.setState("working");
  actor.setTaskbarOver(true);
  run(actor, 3);
  assert.equal(actor.sitting, false);
  clear(actor);
  assert.equal(actor.sitting, false);
  actor.setState("idle");
  run(actor, 5);
  assert.equal(actor.sitting, true);
});

test("出ているあいだに足ぶらぶらを頼まれたら、戻って座ってから見せる", () => {
  const actor = makeActor();
  actor.setTaskbarOver(true);
  actor.playIdle("swing");
  run(actor, 3);
  let shown = false;
  actor.setTaskbarOver(false);
  for (let t = 0; t < 6; t += DT) {
    actor.update(DT);
    shown ||= actor.idleMotion?.act === "swing";
  }
  assert.ok(shown);
});

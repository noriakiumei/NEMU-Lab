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

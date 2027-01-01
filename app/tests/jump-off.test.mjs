import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Scene, Vector3 } from "three";
import { createServer } from "vite";

// 乗っているウィンドウを動かされて飛び降りるとき（#451・#532）：向いている側へ、横幅の 80% だけ、その側を向いて跳ぶ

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
const DT = 1 / 60;
const FLOOR = 850;

function setup(x, facing) {
  const stage = {
    width: 1600, height: 900, floorY: FLOOR, scene: new Scene(), clipInside() {},
    toWorld: (px, y) => new Vector3(px / PX_PER_METER, (900 - y) / PX_PER_METER, 0),
  };
  const body = createPlaceholderBody();
  if (facing !== undefined) body.setFacing(facing);
  const actor = new Actor(stage, body);
  actor.groundMode = true;
  const ledge = { id: 1, left: x - 250, right: x + 250, y: 480, bottom: 750 };
  actor.setLedges([ledge]);
  for (let i = 0; i < 2; i++) actor.update(DT);
  actor.grab(actor.x, actor.groundY);
  actor.dragTo(x, ledge.y + body.seatHeight * PX_PER_METER);
  actor.update(DT);
  return { actor, body, ledge };
}
const advance = (actor, n, each) => { for (let i = 0; i < n; i++) { actor.update(DT); each?.(); } };
const xDir = (body) => body.object.getWorldDirection(new Vector3()).x;
const move = (actor, ledge, dx) => actor.setLedges([{ ...ledge, left: ledge.left + dx, right: ledge.right + dx }]);

for (const side of [-1, 1]) {
  const name = side < 0 ? "左" : "右";
  test(`腰かけていて${name}を向いていたら、${name}へ横幅の 80% 跳ぶ`, () => {
    const { actor, body, ledge } = setup(side < 0 ? 1000 : 600);
    assert.equal(actor.letGo(), true);
    advance(actor, 120);
    assert.equal(actor.sitting, true);
    assert.ok(xDir(body) * side > 0.2);
    const x = actor.x;
    // ウィンドウは反対側へ動かす
    move(actor, ledge, -10 * side);
    assert.equal(actor.sitting, false);
    const xs = [], ys = [];
    advance(actor, 100, () => { xs.push(actor.x); ys.push(body.rig.bones.hips.getWorldPosition(new Vector3()).y); });
    assert.equal(xs[0], x, "押してから動く");
    assert.ok(Math.abs(actor.x - x - side * 0.8 * body.width * PX_PER_METER) < 0.5);
    assert.equal(actor.groundY, FLOOR);
    assert.ok(xDir(body) * side > 0.5, "跳んだ側を向いたまま立つ");
    const steps = ys.slice(1).map((y, i) => Math.abs(y - ys[i]));
    assert.ok(Math.max(...steps) < 0.12, `腰が急に動かない（${Math.max(...steps).toFixed(3)}m）`);
  });

  test(`立っていて斜め後ろの${name}を向いていたら、その側へ向き直って跳ぶ`, () => {
    const { actor, body, ledge } = setup(800);
    actor.letGo();
    advance(actor, 120);
    actor.sitClock.stop();
    actor.ground = ledge.y;
    actor.foot = ledge;
    body.setFacing(side * 2.6);
    advance(actor, 10);
    assert.equal(actor.groundY, ledge.y);
    const x = actor.x;
    move(actor, ledge, 20);
    advance(actor, 100);
    assert.ok((actor.x - x) * side > 10);
    assert.equal(actor.groundY, FLOOR);
    assert.ok(body.object.getWorldDirection(new Vector3()).z > 0, "後ろ向きのままではない");
    assert.ok(xDir(body) * side > 0.5);
  });
}

test("後ろを向いて座ると、近い側へ回る", () => {
  for (const side of [-1, 1]) {
    const { actor, body, ledge } = setup(side < 0 ? 500 : 1100);
    actor.letGo();
    advance(actor, 120);
    actor.sitClock.stop();
    body.setFacing(side * 3.05);
    actor.ground = ledge.y;
    actor.foot = ledge;
    advance(actor, 2);
    actor.sitClock.sit(ledge, false);
    advance(actor, 150);
    assert.ok(Math.abs(body.facing - side * 0.42) < 0.05);
  }
});

test("画面の端では、画面に収まるところまで跳ぶ", () => {
  const { actor, ledge } = setup(1480);
  actor.letGo();
  advance(actor, 120);
  actor.facingSide = 1;
  move(actor, ledge, -10);
  advance(actor, 100);
  assert.ok(actor.x <= 1600 && actor.x >= 1400);
  assert.equal(actor.groundY, FLOOR);
});

test("下にほかのウィンドウがあれば、そこに着地する", () => {
  const { actor, ledge } = setup(600);
  actor.letGo();
  advance(actor, 120);
  const other = { id: 2, left: 100, right: 1500, y: 700, bottom: 840 };
  actor.setLedges([ledge, other]);
  actor.setLedges([{ ...ledge, left: ledge.left + 10, right: ledge.right + 10 }, other]);
  advance(actor, 100);
  assert.equal(actor.groundY, other.y);
});

for (const moved of [true, false]) {
  test(moved ? "飛び降りは移動先の真下で、元のウィンドウを飛び越える" : "足場が消えたら現在地の真下へ落ち、同じウィンドウの別の足場にも乗る", () => {
    const { actor, ledge } = setup(600);
    actor.letGo();
    advance(actor, 120);
    actor.groundReady = true;
    const x = actor.x;
    // 遠い順に並べる。元のウィンドウの足場は、どちらの位置からも届く。
    const far = { ...ledge, id: 2, y: 720 };
    const atDestination = { ...ledge, id: 3, y: 660, left: x + 1 };
    const sameWindow = { ...ledge, id: 4, window: ledge.id, y: 620 };
    const atOrigin = { ...ledge, id: 5, y: 640, open: [[x - 1, x + 1]] };
    const hidden = { ...ledge, id: 6, y: 540, open: [] };
    const candidates = [far, atDestination, atOrigin, sameWindow, hidden];
    if (moved) {
      // 現在地だけに見える足場も、移動先からは選べない。
      actor.setLedges([{ ...ledge, left: ledge.left + 10, right: ledge.right + 10 }, ...candidates]);
    } else {
      actor.setLedges(candidates);
    }
    advance(actor, 100);
    const expected = moved ? atDestination : sameWindow;
    assert.equal(actor.groundY, expected.y);
    assert.equal(actor.footId, expected.id);
  });
}

test("足場が消え、真下に見える足場がなければ床に落ちる", () => {
  const { actor, ledge } = setup(600);
  actor.letGo();
  advance(actor, 120);
  actor.groundReady = true;
  actor.setLedges([{ ...ledge, id: 2, y: 650, open: [[actor.x + 1, ledge.right]] }]);
  advance(actor, 100);
  assert.equal(actor.groundY, FLOOR);
});

for (const side of [-1, 1]) {
  test(`${side < 0 ? "左" : "右"}を向いて座ると、座っても、立っても、その側を向いたまま（決定 027）`, () => {
    // 画面の真ん中が、向いている側の反対にある場所。待機の動き・自由な動きが混ざらないようにする
    const { actor, body, ledge } = setup(side < 0 ? 500 : 1100);
    body.idleActs.length = 0;
    actor.links.update = () => null;
    actor.letGo();
    advance(actor, 120);
    actor.sitClock.stop();
    actor.ground = ledge.y;
    actor.foot = ledge;
    body.setFacing((side * Math.PI) / 2);
    advance(actor, 10);
    const log = [];
    const seen = () => log.push(body.facing);
    actor.sitClock.sit(ledge, false);
    advance(actor, 150, seen);
    assert.ok(actor.sitting && Math.abs(body.facing - side * 0.42) < 0.05, "座っても同じ側を向く");
    actor.sitClock.stand(false);
    advance(actor, 76, seen);
    assert.equal(actor.sitting, false);
    assert.ok(Math.abs(body.facing - side * 0.42) < 0.05, "立っても、座っていた向きのまま");
    // 座る前の向きから、いちどだけ向きを変える（行ったり来たりしない）
    for (let i = 1; i < log.length; i++) assert.ok((log[i - 1] - log[i]) * side > -0.01);
    // 腰かけ直してから飛び降りても、その側へ跳ぶ
    actor.sitClock.sit(ledge, false);
    advance(actor, 120);
    const x = actor.x;
    move(actor, ledge, -10 * side);
    advance(actor, 100);
    assert.ok((actor.x - x) * side > 10, "向いていた側へ跳ぶ");
  });
}

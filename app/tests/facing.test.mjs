import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Scene, Vector3 } from "three";
import { createServer } from "vite";

// 体の向き：360° のどの向きにもなること、どの向きからでも動きができて、終わったら、そのときの向きのまま立つこと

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
const { BehaviorRecord } = await vite.ssrLoadModule("/src/behavior-record.ts");

const DT = 1 / 60;
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/** 毎回同じ並びになる乱数に置きかえる（戻す関数を返す） */
function seedRandom(seed) {
  const real = Math.random;
  let s = seed >>> 0;
  Math.random = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return () => { Math.random = real; };
}

function stand(facing = 0) {
  const stage = {
    width: 1600,
    height: 900,
    floorY: 850,
    scene: new Scene(),
    clipInside() {},
    toWorld: (x, y) => new Vector3(x / PX_PER_METER, (900 - y) / PX_PER_METER, 0),
  };
  const body = createPlaceholderBody();
  body.setFacing(facing);
  const actor = new Actor(stage, body);
  actor.update(DT);
  const feet = ["leftFoot", "rightFoot"].map((name) => body.rig.bones[name]);
  const rest = feet.map((foot) => foot.getWorldPosition(new Vector3()).y);
  return { actor, body, feet, rest };
}

/** until が true を返すまで（長くても seconds 秒）進めて、体の向きを毎フレーム集める */
function run({ actor, body }, seconds, until = () => false) {
  const yaws = [];
  for (let i = 0; i < seconds / DT && !until(); i++) {
    actor.update(DT);
    yaws.push(body.yaw);
  }
  return yaws;
}

const jumpOf = (yaws) => yaws.reduce((most, yaw, i) => (i ? Math.max(most, Math.abs(yaw - yaws[i - 1])) : 0), 0);

test("standing: the facing wanders over the whole circle, back to the viewer included, stepping around without sliding", () => {
  const restore = seedRandom(7);
  const s = stand();
  // 向きの変え方だけを見る（歩く・眺めるは選ばない表にする）
  s.actor.record = new BehaviorRecord([
    { situation: "free", turn: [0, 3.15], distance: [0, null], links: [{ id: "slow-turn", weight: 1, by: [0.8, 2.4], rate: 1.2, front: 0.5, for: [2, 4] }] },
  ]);
  try {
    let last = s.feet.map((foot) => foot.getWorldPosition(new Vector3()));
    // 向きを変えているあいだに、床についている足が動いた距離と、回った角度
    let slide = 0;
    let turned = 0;
    const seen = { front: 0, back: 0, left: 0, right: 0 };
    const yaws = [];
    for (let i = 0; i < 300 / DT; i++) {
      if (i % 3600 === 0) s.actor.wake(); // 居眠りしないように
      s.actor.update(DT);
      const yaw = wrap(s.body.yaw);
      yaws.push(s.body.yaw);
      if (Math.abs(yaw) < 0.5) seen.front++;
      else if (Math.abs(yaw) > Math.PI - 0.5) seen.back++;
      else if (yaw < 0) seen.left++;
      else seen.right++;
      const now = s.feet.map((foot) => foot.getWorldPosition(new Vector3()));
      const turning = yaws.length > 1 ? Math.abs(yaws.at(-1) - yaws.at(-2)) : 0;
      if (turning > 0.003) {
        turned += turning;
        now.forEach((point, index) => {
          const planted = Math.abs(point.y - s.rest[index]) < 0.004 && Math.abs(last[index].y - s.rest[index]) < 0.004;
          if (planted) slide += Math.hypot(point.x - last[index].x, point.z - last[index].z);
        });
      }
      last = now;
    }
    for (const [where, frames] of Object.entries(seen)) assert.ok(frames > 60, `never faced ${where} in 5 minutes (${JSON.stringify(seen)})`);
    assert.ok(jumpOf(yaws) < 0.12, `yaw jumped ${jumpOf(yaws).toFixed(2)} rad in one frame`);
    assert.ok(turned > 20, `turned only ${turned.toFixed(1)} rad in 5 minutes`);
    // 踏みかえて回るので、床についている足はほとんど動かない（置いたあと、立つ形へ少し寄せる分だけ）
    assert.ok(slide / turned < 0.06, `planted feet slid ${((slide / turned) * 100).toFixed(1)} cm per radian of turning`);
  } finally {
    restore();
    s.body.dispose();
  }
});

for (const facing of [0.8, 2.4, -2.9, 3.1, -1.2 + 2 * Math.PI]) {
  const label = `from facing ${facing.toFixed(2)} rad`;

  test(`talking turns towards the viewer enough to see them, and crouching keeps that facing (${label})`, () => {
    const restore = seedRandom(3);
    const s = stand(facing);
    try {
      s.actor.talking = true;
      const talking = run(s, 3);
      s.actor.talking = false;
      let done;
      s.actor.crouch(0.3, (interrupted) => { done = interrupted; });
      const crouching = run(s, 8, () => done !== undefined);
      assert.equal(done, false);
      // 人間（モニター側）を見て話す。真正面までは向ききらず、残りは首で向く。近いほうへ回る
      const end = wrap(talking.at(-1));
      assert.ok(Math.abs(end) < 1, `faced ${end.toFixed(2)} rad while talking`);
      assert.ok(Math.abs(talking.at(-1) - facing) < Math.PI + 0.1, "turned the long way round");
      assert.ok(jumpOf(talking) < 0.12, `yaw jumped ${jumpOf(talking).toFixed(2)} rad in one frame`);
      for (const yaw of crouching) {
        assert.ok(Math.abs(yaw - talking.at(-1)) < 0.35, `turned to ${yaw.toFixed(2)} rad while crouching`);
      }
    } finally {
      restore();
      s.body.dispose();
    }
  });

  test(`a press beside the body turns the short way and stays (${label})`, () => {
    const restore = seedRandom(3);
    const s = stand(facing);
    try {
      for (const side of [1, -1]) {
        let done;
        const from = s.body.yaw;
        s.actor.tap(s.actor.x + side * 90, s.actor.groundY - PX_PER_METER, undefined, (interrupted) => { done = interrupted; });
        const yaws = run(s, 10, () => done !== undefined);
        yaws.push(...run(s, 3));
        assert.equal(done, false);
        const far = Math.max(...yaws.map((yaw) => Math.abs(yaw - from)));
        assert.ok(far <= Math.PI + 0.35, `turned ${far.toFixed(2)} rad away (more than half a turn)`);
        const reached = yaws.some((yaw) => Math.abs(wrap(yaw - side * Math.PI / 2)) < 0.05);
        assert.ok(reached, `never faced the press on side ${side}`);
        assert.ok(Math.abs(wrap(yaws.at(-1) - side * Math.PI / 2)) < 0.5, `ended at ${yaws.at(-1).toFixed(2)} rad`);
        assert.ok(jumpOf(yaws) < 0.25, `yaw jumped ${jumpOf(yaws).toFixed(2)} rad in one frame`);
      }
    } finally {
      restore();
      s.body.dispose();
    }
  });

  test(`a scroll turns to the screen the short way and stays (${label})`, () => {
    const restore = seedRandom(3);
    const s = stand(facing);
    try {
      let done;
      s.actor.scroll(true, 3, (interrupted) => { done = interrupted; });
      const yaws = run(s, 12, () => done !== undefined);
      yaws.push(...run(s, 3));
      assert.equal(done, false);
      const far = Math.max(...yaws.map((yaw) => Math.abs(yaw - facing)));
      assert.ok(far <= Math.PI + 0.35, `turned ${far.toFixed(2)} rad away (more than half a turn)`);
      assert.ok(yaws.some((yaw) => Math.abs(wrap(yaw)) > Math.PI - 0.05), "never turned to the screen");
      assert.ok(Math.abs(wrap(yaws.at(-1))) > Math.PI - 0.5, `ended at ${yaws.at(-1).toFixed(2)} rad`);
      assert.ok(jumpOf(yaws) < 0.25, `yaw jumped ${jumpOf(yaws).toFixed(2)} rad in one frame`);
    } finally {
      restore();
      s.body.dispose();
    }
  });
}

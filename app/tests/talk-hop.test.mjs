import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

// 実行：app/ で `node --test tests/talk-hop.test.mjs`
// はねる形（src/actor/curves.ts の hopAt）と、話しているあいだの体の動き（src/characters/talk-pose.ts）
const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());

const { hopAt } = await vite.ssrLoadModule("/src/actor/curves.ts");
const { HOP_AIR, HOP_HEIGHT, HOP_READY, HOP_TIME, GRAVITY } = await vite.ssrLoadModule("/src/actor/timing.ts");
const { TalkBody } = await vite.ssrLoadModule("/src/characters/talk-pose.ts");
const DT = 1 / 60;

test("はねる：かがんでから跳び、宙にいるあいだはひざを曲げて受けとめない。終わりは立った形に戻る", () => {
  let top = 0;
  let last = hopAt(0);
  for (let t = 0; t <= HOP_TIME + 1e-9; t += DT / 4) {
    const h = hopAt(t);
    const inAir = t > HOP_READY && t < HOP_READY + HOP_AIR;
    if (h.lift > 0) assert.ok(inAir, `${t} 秒で床から離れている`);
    if (inAir) assert.ok(h.bend < 0.01, `${t} 秒で、宙なのに ${h.bend} かがんでいる`);
    for (const key of ["bend", "arms"]) assert.ok(Math.abs(h[key] - last[key]) < 0.06, `${t} 秒で ${key} が飛んだ`);
    top = Math.max(top, h.lift);
    last = h;
  }
  assert.ok(Math.abs(top - HOP_HEIGHT) < 0.002);
  assert.ok(hopAt(HOP_READY / 2).bend > 0.2, "跳ぶ前にかがむ");
  assert.ok(hopAt(HOP_READY + HOP_AIR + 0.09).bend > 0.3, "着地をひざで受けとめる");
  const end = hopAt(HOP_TIME);
  for (const key of ["lift", "bend", "air", "arms"]) assert.ok(Math.abs(end[key]) < 1e-6, `${key} が残っている`);
  assert.ok(Math.abs((8 * HOP_HEIGHT) / HOP_AIR ** 2 - GRAVITY) < 0.5, "宙にいる時間が、重力で落ちる時間と合う");
});

const RIG = { bones: {} };
const REST = { dt: DT, held: 0, floating: 0, crouch: 0, hop: 0, talking: false, lip: null };

/** 0.9 秒ほど話しては 0.3 秒ほど息をつぐ声 */
function voice(t) {
  const level = t % 1.3 > 1 ? 0 : Math.floor(t * 6) % 5 === 0 ? 2 : 1;
  return { vowel: level ? "a" : "n", level };
}

/** 秒数だけ動かして、骨ごとの、角度の大きさのいちばん大きい値と、1 コマで変わった量のいちばん大きい値を返す */
function run(body, seconds, motion) {
  const most = {};
  let jump = 0;
  let before = null;
  for (let t = 0; t < seconds; t += DT) {
    const pose = {};
    body.pose(pose, RIG, { ...REST, ...motion(t) });
    for (const name of new Set([...Object.keys(pose), ...Object.keys(before ?? {})])) {
      most[name] = Math.max(most[name] ?? 0, size(pose[name]));
      if (before) jump = Math.max(jump, size(pose[name], before[name]));
    }
    before = pose;
  }
  return { most, jump };
}
const size = (a, b) => Math.hypot(...["x", "y", "z"].map((k) => (a?.[k] ?? 0) - (b?.[k] ?? 0)));

test("話しているあいだは、頭・体・片手が動き、1 コマで飛ばない。話し終わると、何も足さない", () => {
  const body = new TalkBody();
  assert.deepEqual(run(body, 1, () => ({})).most, {});
  const { most, jump } = run(body, 30, (t) => ({ talking: true, lip: voice(t) }));
  assert.ok(most.head > 0.05 && most.head < 0.3, `頭 ${most.head}`);
  assert.ok(most.spine > 0.01 && most.spine < most.head, `体 ${most.spine}`);
  assert.ok(Math.max(most.rightLowerArm ?? 0, most.leftLowerArm ?? 0) > 0.5, "片手が上がる");
  assert.ok(jump < 0.2, `1 コマで ${jump} 飛んだ`);
  run(body, 2, () => ({}));
  assert.deepEqual(run(body, 0.5, () => ({})).most, {});
});

test("声がなくても話すしぐさをする。腰かけているときは手を出さず、ほかの動きの最中は何も足さない", () => {
  assert.ok(run(new TalkBody(), 20, () => ({ talking: true })).most.head > 0.05);
  const seated = run(new TalkBody(), 30, (t) => ({ talking: true, lip: voice(t), sit: {} })).most;
  assert.ok(seated.head > 0.05);
  assert.equal(seated.rightLowerArm ?? 0, 0);
  assert.equal(seated.leftLowerArm ?? 0, 0);
  assert.deepEqual(run(new TalkBody(), 5, (t) => ({ talking: true, lip: voice(t), groove: {} })).most, {});
});

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Scene, Vector3 } from "three";
import { createServer } from "vite";

const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());

const { Actor } = await vite.ssrLoadModule("/src/actor.ts");
const { planWalk } = await vite.ssrLoadModule("/src/actor/curves.ts");
const { createPlaceholderBody } = await vite.ssrLoadModule("/src/characters/placeholder.ts");
const { PX_PER_METER } = await vite.ssrLoadModule("/src/stage.ts");

const DT = 1 / 60;

function stand() {
  const stage = {
    width: 1600,
    height: 900,
    floorY: 850,
    scene: new Scene(),
    clipInside() {},
    toWorld: (x, y) => new Vector3(x / PX_PER_METER, (900 - y) / PX_PER_METER, 0),
  };
  const body = createPlaceholderBody();
  const actor = new Actor(stage, body);
  actor.update(DT);
  const feet = ["leftFoot", "rightFoot"].map((name) => body.rig.bones[name]);
  const rest = feet.map((foot) => foot.getWorldPosition(new Vector3()).y);
  return { actor, body, feet, rest };
}

/** x まで歩かせて、床についている足（足首が立っているときの高さにある足）が横へ動いた距離の合計と、体の向きを返す */
function walk({ actor, body, feet, rest }, x, after = 0) {
  let done;
  actor.walkTo(x, (interrupted) => { done = interrupted; });
  let last = feet.map((foot) => foot.getWorldPosition(new Vector3()));
  let slide = 0;
  let extra = 0;
  const yaws = [];
  for (let i = 0; i < 1200 && extra <= after; i++) {
    actor.update(DT);
    if (done !== undefined) extra += DT;
    const now = feet.map((foot) => foot.getWorldPosition(new Vector3()));
    now.forEach((point, index) => {
      const planted = Math.abs(point.y - rest[index]) < 0.004 && Math.abs(last[index].y - rest[index]) < 0.004;
      if (planted) slide += Math.hypot(point.x - last[index].x, point.z - last[index].z);
    });
    last = now;
    yaws.push(body.yaw);
  }
  return { done, slide, yaws };
}

test("walk plan: covers the distance, never goes backward, and stays under the cruise speed", () => {
  for (const [dist, v0] of [[900, 0], [60, 0], [8, 0], [400, 300], [30, 300]]) {
    const plan = planWalk(dist, 300, v0, 0.6, 0.6);
    assert.ok(plan.time > 0);
    assert.equal(plan.at(0), 0);
    assert.equal(plan.at(plan.time), dist);
    let previous = 0;
    for (let t = DT; t < plan.time; t += DT) {
      const at = plan.at(t);
      assert.ok(at >= previous - 1e-9, `went backward at ${t} (${dist}, ${v0})`);
      assert.ok((at - previous) / DT <= 300 * 1.02, `faster than cruise at ${t} (${dist}, ${v0})`);
      previous = at;
    }
    assert.ok(dist - previous <= 300 * DT * 1.02, `jumped to the goal (${dist}, ${v0})`);
  }
});

test("walk: planted feet do not slide on the floor", () => {
  const s = stand();
  try {
    const from = s.actor.x;
    const { done, slide } = walk(s, from + 700, 1);
    assert.equal(done, false);
    // 床についた足は clip-feet が床に残す。かかとから着くとき・つま先で蹴るときに足首が動く分も入るので、歩いた距離の 6% まで
    assert.ok(slide < 0.2, `planted feet slid ${(slide * 100).toFixed(1)} cm over a ${(700 / PX_PER_METER).toFixed(1)} m walk`);
  } finally {
    s.body.dispose();
  }
});

test("walk: starting with a big turn, the feet step around instead of spinning on the floor", () => {
  // 右を向いて立っているところから左へ歩く（半回り）。踏みかえて向いたあとは、ani_歩く の歩き
  for (const distance of [120, 300, 700]) {
    const s = stand();
    try {
      s.body.setFacing(Math.PI / 2);
      for (let i = 0; i < 3; i++) s.actor.update(DT);
      const { done, slide, yaws } = walk(s, s.actor.x - distance, 0.5);
      assert.equal(done, false);
      assert.ok(Math.abs(yaws.at(-1) - yaws[0]) > 2.5, "half turn");
      assert.ok(slide < 0.25, `${distance} px: planted feet slid ${(slide * 100).toFixed(1)} cm`);
    } finally {
      s.body.dispose();
    }
  }
});

test("walk: faces the way it walks and keeps that facing after stopping", () => {
  const s = stand();
  try {
    const { yaws } = walk(s, s.actor.x + 700, 1.5);
    const end = yaws[yaws.length - 1];
    assert.ok(Math.abs(end) > 1.2, `turned back toward the front after stopping (yaw ${end.toFixed(2)})`);
    let jump = 0;
    for (let i = 1; i < yaws.length; i++) jump = Math.max(jump, Math.abs(yaws[i] - yaws[i - 1]));
    assert.ok(jump < 0.2, `yaw jumped ${jump.toFixed(2)} rad in one frame`);
  } finally {
    s.body.dispose();
  }
});

test("walk: keeps the walking direction after stopping, whatever the distance", () => {
  // 着く直前に残りの距離が 0 になったり符号が変わったりしても、歩き出す前の向きへ戻らない
  const s = stand();
  try {
    for (const move of [-350, 650, -123.4, 501.3, -777, 160.5, -200, 333.3]) {
      const { done, yaws } = walk(s, s.actor.x + move, 1.5);
      assert.equal(done, false);
      const end = yaws[yaws.length - 1];
      // 待機の動きで体を少しひねる分は見ない
      // 体の向きは -π〜π に丸めずに持っている（後ろ回りで向くこともある）ので、向きの差で比べる
      const off = Math.atan2(Math.sin(end - Math.sign(move) * Math.PI / 2), Math.cos(end - Math.sign(move) * Math.PI / 2));
      assert.ok(Math.abs(off) < 0.5, `after walking ${move} px, turned to ${end.toFixed(2)} rad`);
    }
  } finally {
    s.body.dispose();
  }
});

test("walk: a short move nearby keeps the current facing", () => {
  const s = stand();
  try {
    const first = walk(s, s.actor.x + 700, 0.5);
    const facing = first.yaws[first.yaws.length - 1];
    const { done, slide, yaws } = walk(s, s.actor.x - 0.3 * PX_PER_METER, 0.5);
    assert.equal(done, false);
    for (const yaw of yaws) assert.ok(Math.abs(yaw - facing) < 0.35, `turned for a short move (yaw ${yaw.toFixed(2)}, was ${facing.toFixed(2)})`);
    assert.ok(slide < 0.08, `planted feet slid ${(slide * 100).toFixed(1)} cm on a short move`);
  } finally {
    s.body.dispose();
  }
});

/** 歩いているあいだ、同じ側の手と足がいっしょに前へ出ているコマの数と、脚が開いているコマの数を数える */
function watchLimbs({ actor, body }) {
  const at = (name) => body.rig.bones[name].getWorldPosition(new Vector3());
  let same = 0;
  let open = 0;
  return {
    step() {
      actor.update(DT);
      const front = new Vector3(Math.sin(body.yaw), 0, Math.cos(body.yaw));
      const ahead = (name, from) => at(name).sub(at(from)).dot(front);
      const foot = ahead("leftFoot", "rightFoot");
      const hand = ahead("leftHand", "leftUpperArm") - ahead("rightHand", "rightUpperArm");
      // 手や足が入れ替わるところ（そろっている）と、立ち止まっているときの待機の腕のずれは数えない
      if (Math.abs(foot) > 0.06) open++;
      // 計算した歩き（walk-clip）は、人の歩きと同じく、腕が脚より少し早く振り返す。振り返しはじめの小さなずれは数えない
      const loose = body.clipWalk ? 0.15 : body.gait.speed >= 0.08 ? 0.03 : 0.07;
      if (Math.abs(foot) > 0.06 && Math.abs(hand) > loose && foot * hand > 0) same++;
    },
    get same() { return same; },
    get open() { return open; },
  };
}

for (const first of [-1, 1]) {
  test(`walk: the hand and foot on the same side never go forward together (starting toward ${first})`, () => {
    const scene = stand();
    const { actor } = scene;
    actor.x = 800;
    const limbs = watchLimbs(scene);
    // 歩き出して止まる → 向きを変えて歩き出す → 歩いている途中で引き返す
    const go = (x, stopEarly) => {
      let done = false;
      actor.walkTo(x, () => { done = true; });
      for (let i = 0; i < (stopEarly ?? 1800) && !done; i++) limbs.step();
      if (!stopEarly) for (let i = 0; i < 60; i++) limbs.step();
    };
    go(800 + first * 400);
    go(800 - first * 300);
    go(800 + first * 300, 90);
    go(800 - first * 300);
    assert.ok(limbs.open > 100, `feet apart in ${limbs.open} frames`);
    assert.equal(limbs.same, 0);
  });
}

for (const facing of [false, true]) {
  test(`walk: the body is carried past the middle of the feet when the front foot lands (${facing ? "already facing the way" : "turning from the front"})`, () => {
    // 後ろの足で蹴って体を前へ送り、着いた前の足に乗る。体が足より後ろに残ったまま歩かない（決定 060）
    const s = stand();
    const { actor, body } = s;
    try {
      actor.x = 200;
      if (facing) walk(s, actor.x + 300, 1);
      actor.walkTo(actor.x + 1200);
      const at = (name) => body.rig.bones[name].getWorldPosition(new Vector3()).x;
      const gaps = [];
      for (let i = 0; i < 220; i++) {
        actor.update(DT);
        const feet = [at("leftFoot"), at("rightFoot")];
        gaps.push({ wide: Math.abs(feet[0] - feet[1]), off: at("hips") - (feet[0] + feet[1]) / 2, clip: body.clipWalk });
      }
      // 両足の間がいちばん開いたところ（前の足が着くところ）。歩き出しの 1 歩は、同じ歩きを小さくしたものなので、ここでは見ない
      const lands = gaps.filter((g, i) => i > 0 && i < 219 && g.wide > 0.4 && g.wide >= gaps[i - 1].wide && g.wide > gaps[i + 1].wide);
      assert.ok(lands.length >= 4, `${lands.length} steps`);
      assert.ok(lands.every((g) => g.clip));
      const mean = lands.reduce((sum, g) => sum + g.off, 0) / lands.length;
      assert.ok(mean > 0.04, `hips ${(mean * 100).toFixed(1)} cm from the middle of the feet`);
    } finally {
      body.dispose();
    }
  });
}

test("walk: the supporting knee stays nearly straight, and the hips stay high while starting", () => {
  // 支える脚のひざを曲げすぎない。腰が低いと、支えるあいだずっとひざが曲がったままになる（決定 060）
  const s = stand();
  const { actor, body } = s;
  try {
    actor.x = 200;
    const at = (name) => body.rig.bones[name].getWorldPosition(new Vector3());
    const high = at("hips").y;
    const knee = (side) => {
      const [hip, mid, foot] = ["UpperLeg", "LowerLeg", "Foot"].map((bone) => at(side + bone));
      return (mid.clone().sub(hip).angleTo(foot.sub(mid)) * 180) / Math.PI;
    };
    actor.walkTo(actor.x + 1300);
    let low = high;
    const passing = [];
    let before = 0;
    for (let i = 0; i < 260; i++) {
      actor.update(DT);
      low = Math.min(low, at("hips").y);
      const gap = at("leftFoot").x - at("rightFoot").x;
      // 片足で立ち、もう片方の足が横を通るところ
      if (i > 60 && i < 220 && gap * before < 0) passing.push(knee(at("leftFoot").y < at("rightFoot").y ? "left" : "right"));
      before = gap;
    }
    assert.ok(high - low < 0.05, `hips sank ${((high - low) * 100).toFixed(1)} cm`);
    assert.ok(passing.length >= 4, `${passing.length} steps`);
    for (const bend of passing) assert.ok(bend < 32, `supporting knee bent ${bend.toFixed(0)} degrees`);
  } finally {
    body.dispose();
  }
});

test("walk: one walk whatever the distance: every step after the first turn is the computed walk", () => {
  // 足の運びの違う 2 つの歩きが途中で入れ替わると、途中から別の歩きに見える。踏みかえたあとは、短い歩きも、止まるまで計算した歩きだけ
  for (const distance of [120, 150, 300, 500, 700, 1100]) {
    const s = stand();
    try {
      s.actor.x = 200;
      let done = false;
      s.actor.walkTo(200 + distance, () => { done = true; });
      let at = null;
      for (let i = 0; i < 600 && !done; i++) {
        s.actor.update(DT);
        if (s.body.clipWalk) at ??= i * DT;
        else assert.equal(at, null, `${distance} px: left the computed walk at ${(i * DT).toFixed(2)} s`);
      }
      assert.ok(done && at < 0.5, `${distance} px: the computed walk began at ${at?.toFixed(2)} s`);
      assert.ok(Math.abs(s.actor.x - (200 + distance)) < 5);
      // 着いたら、足がそろっている（待機の動きで体を少しひねる分は見ない）
      for (let i = 0; i < 20; i++) s.actor.update(DT);
      const [left, right] = s.feet.map((foot) => foot.getWorldPosition(new Vector3()).x);
      assert.ok(Math.abs(left - right) < 0.04, `${distance} px: feet ${(Math.abs(left - right) * 100).toFixed(1)} cm apart after stopping`);
    } finally {
      s.body.dispose();
    }
  }
});

test("walk: the foot that carries the body stays put from the first step to the last, even on a short walk", () => {
  for (const distance of [150, 300, 700]) {
    const s = stand();
    const { actor, body, feet } = s;
    try {
      actor.x = 200;
      let done = false;
      actor.walkTo(200 + distance, () => { done = true; });
      // もう片方の足が上がっているあいだ、足の裏全体で床についている足首は、同じ場所に残る
      const from = [null, null];
      let worst = 0;
      let seen = 0;
      for (let i = 0; i < 600 && !done; i++) {
        actor.update(DT);
        const at = feet.map((foot) => foot.getWorldPosition(new Vector3()));
        at.forEach((point, k) => {
          const alone = at[1 - k].y - s.rest[1 - k] > 0.03 && Math.abs(point.y - s.rest[k]) < 0.004;
          if (!alone) from[k] = null;
          else seen++, worst = Math.max(worst, Math.hypot(point.x - (from[k] ??= point).x, point.z - from[k].z));
        });
      }
      assert.ok(seen > 15, `${distance} px: ${seen} frames on one foot`);
      assert.ok(worst < 0.015, `${distance} px: the standing foot slid ${(worst * 100).toFixed(1)} cm`);
    } finally {
      body.dispose();
    }
  }
});

test("walk: sent back right after arriving, the feet step around before the body travels", () => {
  // 着いた直後（歩きの形がまだ残っているあいだ）も、しばらく立ってからも、同じように踏みかえて歩き出す
  for (const wait of [0, 1, 3, 6, 9, 15, 30]) {
    const s = stand();
    const { actor, body, feet, rest } = s;
    try {
      actor.x = 400;
      let done = false;
      actor.walkTo(1000, () => { done = true; });
      for (let i = 0; i < 600 && !done; i++) actor.update(DT);
      assert.ok(done);
      for (let i = 0; i < wait; i++) actor.update(DT);
      done = false;
      actor.walkTo(400, () => { done = true; });
      const from = [null, null];
      const start = actor.x;
      let worst = 0;
      let faced = null;
      let lifted = 0;
      for (let i = 0; i < 600 && !done; i++) {
        actor.update(DT);
        const at = feet.map((foot) => foot.getWorldPosition(new Vector3()));
        if (Math.abs(actor.x - start) < 1) lifted = Math.max(lifted, ...at.map((point, k) => point.y - rest[k]));
        if (Math.abs(actor.x - start) > 0.3 * PX_PER_METER) faced ??= Math.sin(body.yaw);
        at.forEach((point, k) => {
          const alone = at[1 - k].y - rest[1 - k] > 0.03 && Math.abs(point.y - rest[k]) < 0.004;
          if (!alone) from[k] = null;
          else worst = Math.max(worst, Math.hypot(point.x - (from[k] ??= point).x, point.z - from[k].z));
        });
      }
      assert.ok(lifted > 0.03, `after ${wait} frames: no foot stepped before the body travelled`);
      assert.ok(faced < -0.8, `after ${wait} frames: facing ${faced.toFixed(2)} after 30 cm`);
      assert.ok(worst < 0.02, `after ${wait} frames: the standing foot slid ${(worst * 100).toFixed(1)} cm`);
    } finally {
      body.dispose();
    }
  }
});

for (const to of [-1, 1]) {
  test(`walk: starting from the front, the weight shifts and a foot steps before the body travels (toward ${to})`, () => {
    const s = stand();
    const { actor, body, feet, rest } = s;
    try {
      actor.x = 800;
      const hips = () => body.rig.bones.hips.getWorldPosition(new Vector3()).x;
      actor.walkTo(800 + to * 600);
      actor.update(DT);
      const start = hips();
      let back = 0;
      let stepped = null;
      let twist = 0;
      for (let i = 0; i < 80; i++) {
        actor.update(DT);
        const travel = (hips() - start) * to;
        back = Math.min(back, travel);
        feet.forEach((foot, index) => {
          const point = foot.getWorldPosition(new Vector3());
          if (point.y - rest[index] > 0.03) stepped ??= travel;
          if (Math.abs(point.y - rest[index]) > 0.004) return;
          // 床についている足のつま先の向きと、骨盤の向きの差
          const facing = (bone) => { const v = bone.getWorldDirection(new Vector3()); return Math.atan2(v.x, v.z); };
          const off = facing(foot) - facing(body.rig.bones.hips);
          twist = Math.max(twist, Math.abs(Math.atan2(Math.sin(off), Math.cos(off))));
        });
      }
      assert.ok(back < -0.01, `weight shifted ${(-back * 100).toFixed(1)} cm onto the standing foot`);
      assert.ok(stepped !== null && stepped < 0.01, `the body had travelled ${(stepped * 100).toFixed(1)} cm when the foot rose`);
      assert.ok(twist < 1.1, `the standing foot was twisted ${((twist * 180) / Math.PI).toFixed(0)} degrees from the hips`);
    } finally {
      body.dispose();
    }
  });
}

test("walk: each body uses the walk computed for it, and the debug choice wins", async () => {
  const { walkClip } = await vite.ssrLoadModule("/src/characters/walk-clip.ts");
  const nemu = walkClip(), nelka = walkClip("nelka");
  assert.ok(nemu && nelka && nemu !== nelka);
  assert.equal(walkClip(undefined), nemu);
  const before = globalThis.localStorage;
  globalThis.localStorage = { getItem: () => "normal" };
  try {
    assert.ok(walkClip("nelka") === walkClip() && walkClip() !== nemu && walkClip() !== nelka);
  } finally {
    globalThis.localStorage = before;
  }
});

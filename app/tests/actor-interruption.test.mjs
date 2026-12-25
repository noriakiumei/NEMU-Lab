import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Group, Scene, Vector3 } from "three";
import { createServer } from "vite";

const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());

const { Actor } = await vite.ssrLoadModule("/src/actor.ts");
const { CUE_PICKUP, cueBoardLayout, cueGrip } = await vite.ssrLoadModule("/src/cue-board.ts");
const { createPlaceholderBody } = await vite.ssrLoadModule("/src/characters/placeholder.ts");
const { createSlimeBody } = await vite.ssrLoadModule("/src/characters/slime.ts");
const { PX_PER_METER } = await vite.ssrLoadModule("/src/stage.ts");

function makeActor(body) {
  const stage = {
    width: 1200,
    height: 900,
    floorY: 850,
    scene: new Scene(),
    clipInside() {},
    toWorld: (x, y) => new Vector3(x / PX_PER_METER, (900 - y) / PX_PER_METER, 0),
  };
  const actor = new Actor(stage, body);
  actor.update(1 / 60);
  return actor;
}

function advance(actor, frames) {
  for (let frame = 0; frame < frames; frame++) actor.update(1 / 60);
}

for (const raised of [false, true]) {
  test(`${raised ? "portrait" : "landscape"} cue keeps its orientation as both hands bring it around`, () => {
    const body = createPlaceholderBody();
    // The placeholder ends at the forearm. Give this fixture wrists like a VRM rig.
    for (const [side, direction] of [["left", 1], ["right", -1]]) {
      const wrist = new Group();
      wrist.position.x = direction * 0.26;
      body.rig.bones[`${side}LowerArm`].add(wrist);
      body.rig.bones[`${side}Hand`] = wrist;
    }
    const actor = makeActor(body);
    actor.update(1 / 60, { progress: CUE_PICKUP - 0.01, raised, flip: 0 });
    assert.equal(actor.cueBounds, null);

    actor.update(1 / 60, { progress: CUE_PICKUP, raised, flip: 0 });
    const board = actor.cueBoard.object;
    assert.ok(board.getWorldPosition(new Vector3()).z < 0, "pickup should be farther from the viewer than the actor");
    assert.ok(Math.cos(board.parent.rotation.y) < -0.99, "the actor should be turned away at pickup");
    assert.ok(actor.cueBounds.width > 2, "the board should keep its width at pickup");
    const leftWrist = body.rig.bones.leftHand;
    const pickup = { progress: CUE_PICKUP, raised, flip: 0 };
    const pickupGrip = cueGrip(cueBoardLayout(body.height, pickup), 1, pickup);
    assert.ok(leftWrist.getWorldPosition(new Vector3())
      .distanceTo(board.parent.localToWorld(pickupGrip.offset.add(board.position))) < 0.015);

    actor.update(1 / 60, { progress: 0.69, raised, flip: 0 });
    assert.ok(Math.abs(Math.cos(board.parent.rotation.y)) < 0.01, "the actor should be in profile on the way back");
    assert.ok(actor.cueBounds.width < 2, "the board should turn with the actor in profile");

    actor.update(1 / 60, { progress: 1, raised, flip: 0 });
    assert.ok(board.getWorldPosition(new Vector3()).z > 0, "the board should finish between the viewer and the actor");
    assert.ok(actor.cueBounds.width > 2, "the front of the board should be visible");
    const wrist = board.worldToLocal(board.parent.localToWorld(body.cueWrist()));
    assert.ok(Math.abs(wrist.x) > 0.5 && wrist.z < -0.05, "the wrist belongs outside the edge and behind the face");
    const left = board.worldToLocal(leftWrist.getWorldPosition(new Vector3()));
    assert.ok(Math.abs(left.x + wrist.x) < 0.015 && Math.abs(left.y - wrist.y) < 0.015,
      "both wrists should hold the sides at the same height");
  });
}

function advanceUntil(actor, predicate, message) {
  for (let frame = 0; frame < 360 && !predicate(); frame++) advance(actor, 1);
  assert.ok(predicate(), message);
}

test("the head bump cups both hands around the head, holds the grip, and slowly releases it", () => {
  const body = createPlaceholderBody();
  const actor = makeActor(body);
  const { head, leftShoulder, rightShoulder } = body.rig.bones;
  // 頭頂より上に髪があるモデルと同じ寸法にする。
  body.model.crownOffset = new Vector3(0, body.crownToHead - 0.15, 0);
  const sides = ["left", "right"];
  const x = actor.x;
  const grip = actor.groundY - 100;
  const hair = grip - actor.groundY + body.height * PX_PER_METER;
  const crown = grip - actor.crownY;
  let contacts = 0;
  actor.onHeadBump = () => { contacts++; };
  const bumping = () => actor.motionNames.includes("ani_画面上端に頭をぶつける");
  const handsFromHead = () => sides.map((side) => body.rig.bones[`${side}Hand`]
    .getWorldPosition(new Vector3()).distanceTo(head.getWorldPosition(new Vector3())));
  const fingerBends = () => sides.flatMap((side) => [
    "ThumbDistal", "IndexIntermediate", "MiddleIntermediate", "RingIntermediate", "LittleIntermediate",
  ].map((joint) => Math.abs(body.rig.bones[`${side}${joint}`].rotation.z)));
  let bump;
  const settle = body.settle.bind(body);
  body.settle = (motion, ...args) => {
    bump = motion.headBump;
    settle(motion, ...args);
  };

  actor.grab(x, grip);
  actor.dragTo(x, (hair + crown) / 2);
  advance(actor, 15);
  assert.equal(bumping(), false);
  assert.equal(contacts, 0);

  actor.dragTo(x, crown - 20);
  advance(actor, 1);
  assert.equal(bumping(), true);
  assert.equal(contacts, 1);
  assert.ok(head.rotation.x > 0.18);
  assert.ok(leftShoulder.rotation.z > 0.12);
  assert.ok(rightShoulder.rotation.z < -0.15);
  const beforeReach = handsFromHead();
  advance(actor, 24);
  assert.ok(handsFromHead().every((distance, index) => distance < beforeReach[index]));
  assert.ok(fingerBends().every((bend) => bend > 0.2));
  advance(actor, 39); // 衝突から約 1 秒たっても、両手を離さず痛そうな顔を続ける。
  assert.equal(bump.hold, 1);
  assert.equal(bump.pain, 1);
  advance(actor, 35);
  assert.ok(bump.hold > 0.2 && bump.hold < 0.8);
  assert.ok(fingerBends().every((bend) => bend > 0 && bend < 0.4));

  for (let frame = 0; frame < 70; frame++) {
    actor.dragTo(x, crown - 20);
    advance(actor, 1);
  }
  assert.equal(bumping(), false);
  assert.equal(contacts, 1);
  assert.ok(fingerBends().every((bend) => bend === 0));
  actor.dragTo(x, crown + 30);
  advance(actor, 1);
  actor.dragTo(x, crown - 20);
  advance(actor, 1);
  assert.equal(bumping(), true);
  assert.equal(contacts, 2);
});

for (const side of [-1, 1]) {
  test(`standing press uses the index finger on screen side ${side} and waits for the click`, () => {
    const body = createPlaceholderBody();
    const actor = makeActor(body);
    // 待機のきょろきょろ（体ごと左右を見る）が最後の 2 秒に始まると、押した側へ向いたままかを確かめられないので、始めない
    actor.idleClock.pick = () => null;
    const x = actor.x + side * 96;
    const y = actor.groundY - 1.0 * PX_PER_METER;
    const notifications = [];
    const arm = side === 1 ? "left" : "right";
    const { head, hips, spine, [`${arm}Shoulder`]: shoulder, [`${arm}IndexProximal`]: index,
      [`${arm}MiddleProximal`]: middle } = body.rig.bones;
    actor.pressForAction(x, y, () => {
      const tip = actor.fingertip;
      assert.ok(tip && Math.hypot(tip.x - x, tip.y - y) < 3, `expected the fingertip at ${x}, ${y}; got ${JSON.stringify(tip)}`);
      assert.ok(Math.abs(body.yaw - side * Math.PI / 2) < 0.01);
      assert.ok(body.object.position.x * side > 0.045);
      assert.ok(spine.rotation.x > 0.08);
      assert.ok(Math.abs(hips.rotation.y) < 0.02);
      assert.ok(shoulder.rotation.z * side > 0.12);
      assert.equal(body.tappingHand, arm);
      assert.ok(Math.abs(head.rotation.x) > 0.1);
      assert.ok(head.rotation.y * side > 0.2);
      assert.ok(Math.abs(index.rotation.z) < 0.05);
      assert.ok(Math.abs(middle.rotation.z) > 0.6);
      notifications.push("touch");
    }, (interrupted) => notifications.push(interrupted), 239);
    advanceUntil(actor, () => notifications.length > 0, "the finger should touch the target");
    actor.release(238);
    advance(actor, 90);
    assert.deepEqual(notifications, ["touch"]);
    assert.ok(Math.abs(body.yaw - side * Math.PI / 2) < 0.01);
    actor.release(239);
    advanceUntil(actor, () => notifications.length === 2, "the actor should finish after release");
    assert.equal(notifications[1], false);
    // 押した側を向いたまま（元の向きへは戻らない）
    assert.ok(Math.abs(body.yaw - side * Math.PI / 2) < 0.05);
    advance(actor, 120);
    assert.ok(Math.abs(body.yaw - side * Math.PI / 2) < 0.05);
    assert.ok(Math.abs(middle.rotation.z) < 0.05);
  });
}

test("interrupting a tap while reaching does not send a contact", () => {
  const actor = makeActor(createPlaceholderBody());
  const notifications = [];
  actor.tap(actor.x - 75, actor.groundY - PX_PER_METER, () => notifications.push("touch"),
    (interrupted) => notifications.push(interrupted));
  advance(actor, 12);
  actor.crouch(0.1);
  advance(actor, 90);
  assert.deepEqual(notifications, [true]);
});

test("the arm accelerates and slows down, starting before the second step of the turn ends", () => {
  const body = createPlaceholderBody();
  const actor = makeActor(body);
  const frames = [];
  const pose = body.pose.bind(body);
  body.pose = (motion) => {
    if (motion.tap?.point) frames.push([motion.tap.k, motion.tap.point.turn, motion.tap.point.weight]);
    pose(motion);
  };
  actor.tap(actor.x + 85, actor.groundY - PX_PER_METER);
  advance(actor, 46);
  const delta = (frame) => frames[frame][0] - frames[frame - 1][0];
  const start = frames.findIndex(([arm]) => arm > 0);
  const end = frames.findIndex(([arm]) => arm >= 1);
  const middle = Math.round((start + end) / 2);
  assert.ok(start > 0 && end > start + 6);
  assert.ok(delta(middle) > 3 * delta(start + 1));
  assert.ok(delta(middle) > 3 * delta(end - 1));
  assert.ok(frames[start][1] > 0.5 && frames[start][1] < 1);
  assert.ok(frames.some(([arm, turn, weight]) => arm > 0 && turn > 0.5 && turn < 1 && weight > 0));
});

test("the elbow leads, the index finger bends, the forearm rotates, and then the arm reaches the contact", () => {
  const body = createPlaceholderBody();
  const actor = makeActor(body);
  const frames = [];
  const pose = body.pose.bind(body);
  body.pose = (motion) => {
    if (motion.tap?.point) frames.push(motion.tap.point);
    pose(motion);
  };
  let contact = null;
  actor.tap(actor.x - 85, actor.groundY - PX_PER_METER, () => { contact = frames.at(-1); });
  advanceUntil(actor, () => contact !== null, "expected a contact after the arm preparation");
  const out = frames.findIndex((point) => point.elbow > 0.5);
  const bent = frames.findIndex((point) => point.indexBend > 0.9);
  const rolled = frames.findIndex((point) => point.roll > 0.5);
  const reached = frames.findIndex((point) => point.extend > 0.5);
  assert.ok(out >= 0 && out < bent);
  assert.ok(bent < rolled && rolled < reached && reached < frames.length - 1);
  assert.equal(frames[bent].finger, 1);
  assert.ok(frames[bent].roll < 0.1);
  // 伸ばす前に、手を少し引く
  assert.ok(frames.slice(bent, reached).some((point) => point.extend < -0.05));
  assert.equal(contact.indexBend, 0);
  assert.equal(contact.roll, 1);
  assert.ok(Math.abs(contact.extend - 1) < 1e-9);
  assert.ok(contact.elbow > 0.2 && contact.elbow < 0.5);
});

for (const side of [-1, 1]) {
  test(`quarter turn takes one step at a time on screen side ${side}`, () => {
    const body = createPlaceholderBody();
    const actor = makeActor(body);
    const leading = side === 1 ? "left" : "right";
    const following = side === 1 ? "right" : "left";
    const feet = [leading, following].map((name) => body.rig.bones[`${name}Foot`]);
    const restY = feet.map((foot) => foot.getWorldPosition(new Vector3()).y);
    const stance = [null, null];
    const lifts = [0, 0];
    actor.tap(actor.x + side * 90, actor.groundY - PX_PER_METER);
    for (let frame = 0; frame < 28; frame++) {
      advance(actor, 1);
      const progress = Math.abs(body.yaw) / (Math.PI / 2);
      const moving = progress < 0.5 ? 0 : 1;
      const planted = 1 - moving;
      const points = feet.map((foot) => foot.getWorldPosition(new Vector3()));
      stance[planted] ??= points[planted];
      assert.ok(points[planted].distanceTo(stance[planted]) < 0.012);
      lifts[moving] = Math.max(lifts[moving], points[moving].y - restY[moving]);
    }
    assert.ok(lifts.every((height) => height > 0.03));
  });
}

function lowPress(how, onTouch, onDone, id) {
  const body = createPlaceholderBody();
  const actor = makeActor(body);
  const pose = body.pose.bind(body);
  let motion;
  body.pose = (value) => {
    motion = value;
    pose(value);
  };
  const aboveFloor = actor.sampleLowStart(how);
  if (aboveFloor) {
    actor.moveTo(aboveFloor.x, aboveFloor.y);
    advance(actor, 180);
  }
  const at = actor.sampleLow(how);
  actor.pressAt(at.x, at.y, onTouch, onDone, undefined, id);
  const ready = () => {
    if (how === "squat") return motion?.low?.kind === "squat" && motion.low.squat > 0.4;
    if (how === "prone") return motion?.low?.kind === "edge" && motion.low.prone > 0.8;
    return motion?.low?.drop?.phase === "air" && actor.liftHeight > 0.35;
  };
  advanceUntil(actor, ready, `expected a ${how} press before interrupting`);
  return { actor, body, motion: () => motion, at };
}

for (const [name, makeBody] of [["humanoid", createPlaceholderBody], ["slime", createSlimeBody]]) {
  test(`${name} stays upright when a rear-facing scroll is interrupted`, () => {
    const body = makeBody();
    const actor = makeActor(body);
    const notifications = [];
    actor.scroll(true, 4, (interrupted) => notifications.push(interrupted));
    advance(actor, 120);
    assert.ok(new Vector3(0, 0, 1).applyQuaternion(body.object.quaternion).z < -0.9);

    actor.tap();
    for (let frame = 0; frame < 60; frame++) {
      advance(actor, 1);
      assert.ok(new Vector3(0, 1, 0).applyQuaternion(body.object.quaternion).y > 0.99);
    }
    assert.deepEqual(notifications, [true]);
  });
}

test("grabbing in midair keeps the body at the cursor's height until it is moved", () => {
  const body = createPlaceholderBody();
  const actor = makeActor(body);
  const notifications = [];
  actor.jump((interrupted) => notifications.push(interrupted));
  advance(actor, 24);
  assert.ok(actor.liftHeight > 0.4);
  const pointer = { x: actor.x, y: actor.headY + 30 };
  const root = body.object.parent;
  const beforeGrab = root.position.y;

  actor.grab(pointer.x, pointer.y);
  advance(actor, 18);
  assert.ok(Math.abs(root.position.y - beforeGrab) < 0.02);
  assert.equal(actor.dragTo(pointer.x, pointer.y), 0);
  actor.dragTo(pointer.x - 60, pointer.y - 45);
  advance(actor, 1);
  assert.ok(Math.abs(root.position.y - beforeGrab - 45 / PX_PER_METER) < 0.02);
  assert.equal(actor.letGo(), true);
  advance(actor, 60);
  assert.deepEqual(notifications, [true]);
});

test("a click during a jump returns to the original ground height", () => {
  const body = createPlaceholderBody();
  const actor = makeActor(body);
  const floor = actor.groundY;
  actor.jump();
  advance(actor, 24);
  actor.grab(actor.x, actor.headY + 30);
  assert.equal(actor.letGo(), false);
  actor.hop();
  advance(actor, 60);
  assert.equal(actor.groundY, floor);
  assert.ok(actor.liftHeight < 0.01);
});

for (const how of ["squat", "prone", "drop"]) {
  test(`${how} press stops and notifies once when grabbed`, () => {
    const interrupted = [];
    const { actor, body, motion, at } = lowPress(how, undefined, (value) => interrupted.push(value));
    const pointer = { x: actor.x, y: actor.headY + 30 };
    assert.equal(actor.passesClicksAt(at.x, at.y), true);
    assert.equal(actor.passesClicksAt(pointer.x, pointer.y), false);
    const before = body.object.parent.position.y;
    actor.grab(pointer.x, pointer.y);
    advance(actor, 1);
    assert.ok(Math.abs(body.object.parent.position.y - before) < 0.04);
    assert.equal(motion().low, null);
    assert.equal(actor.footing, null);
    actor.dragTo(pointer.x - 50, pointer.y - 40);
    assert.equal(actor.letGo(), true);
    advance(actor, 60);
    assert.deepEqual(interrupted, [true]);
  });

  test(`${how} press stops before a replacement scroll starts`, () => {
    const interrupted = [];
    const done = [];
    const { actor, motion } = lowPress(how, undefined, (value) => interrupted.push(value));
    actor.scroll(true, 1, (value) => done.push(value));
    // とびおりている途中なら、足が着いてから次の動きを始める
    if (how === "drop") advanceUntil(actor, () => motion().scroll, "the scroll should start after landing");
    else advance(actor, 1);
    assert.equal(motion().low, null);
    assert.ok(motion().scroll);
    advance(actor, 100);
    assert.deepEqual(interrupted, [true]);
    assert.deepEqual(done, [false]);
  });
}

test("an identified low press responds only to its own release", () => {
  let touches = 0;
  const done = [];
  const { actor } = lowPress("squat", () => touches++, (value) => done.push(value), 42);
  actor.setState("done");
  actor.release(41);
  advance(actor, 100);
  assert.equal(touches, 1);
  assert.deepEqual(done, []);
  actor.release(42);
  advance(actor, 100);
  assert.deepEqual(done, [false]);
});

test("turning off dynamic idle stops an autonomous walk and still allows commanded walks", () => {
  const actor = makeActor(createPlaceholderBody());
  const target = actor.x - 350;
  const interrupted = [];
  actor.walkTo(target, (result) => interrupted.push(result), "free");
  advance(actor, 30);
  const stoppedAt = actor.x;
  actor.setDynamicIdle(false);
  advance(actor, 120);
  assert.deepEqual(interrupted, [true]);
  assert.equal(actor.x, stoppedAt);
  assert.equal(actor.canStroll, false);

  actor.walkTo(target);
  advanceUntil(actor, () => actor.x === target, "an explicit walk should still reach its destination");
  actor.setDynamicIdle(true);
  advance(actor, 60);
  assert.equal(actor.canStroll, true);
});

test("turning off dynamic idle keeps stationary idle poses available", () => {
  const actor = makeActor(createPlaceholderBody());
  actor.setDynamicIdle(false);
  actor.playIdle("yawn");
  advance(actor, 30);
  assert.equal(actor.idleMotion?.act, "yawn");
});

test("an explicit motion replaces the idle pose on its first frame", () => {
  const actor = makeActor(createPlaceholderBody());
  actor.playIdle("phone");
  advance(actor, 90);
  assert.equal(actor.idleMotion?.act, "phone");
  actor.jump();
  advance(actor, 1);
  assert.equal(actor.idleMotion, null);
});

test("an AI press chosen by height finishes on its own identified release", () => {
  const actor = makeActor(createPlaceholderBody());
  let touches = 0;
  const done = [];
  actor.pressForAction(actor.x + 80, 850 - 60, () => touches++, (value) => done.push(value), 7);
  actor.setState("done");
  advanceUntil(actor, () => touches === 1, "the finger should reach the target");
  actor.release(7);
  // 押しっぱなしの上限（5 秒）を待たずに、離してから 2 秒以内に終わる
  advance(actor, 120);
  assert.deepEqual(done, [false]);
});

test("a sleepy actor sits down before it dozes (never dozes standing)", () => {
  const body = createPlaceholderBody();
  body.idleActs = ["look", "phone", "doze", "nodOff"];
  const actor = makeActor(body);
  let satFirst = null;
  // 居眠りの段階（180 秒）を過ぎるまで、0.1 秒ずつ進める
  for (let i = 0; i < 2600; i++) {
    actor.update(0.1);
    const act = actor.idleMotion?.act;
    if (act === "doze" || act === "nodOff") {
      assert.equal(actor.sitting, true, "眠るときは腰かけている");
      satFirst ??= act;
    }
  }
  assert.equal(satFirst, "nodOff");
  assert.equal(actor.idleMotion?.act, "doze");
});

test("しまいかけたタブが戻ったら、手を止めてから紙を開き直して返す（提案1）", () => {
  const actor = makeActor(createPlaceholderBody());
  let back = 0;
  actor.pocket(null, "x", undefined, "fold");
  advance(actor, 90); // 1.5 秒：2 回目に折っている
  const was = actor.pocketing.t;
  assert.equal(actor.stopPocket(() => back++), true);
  advance(actor, 12);
  assert.equal(actor.pocketing.t, was, "まず手が止まる");
  assert.equal(back, 0);
  advance(actor, 60);
  assert.equal(back, 1);
  assert.equal(actor.pocketing, null);
});

test("紙を返しかけたところへまた閉じたら、返すのをやめてしまい終える", () => {
  const actor = makeActor(createPlaceholderBody());
  let back = 0;
  let done = 0;
  actor.pocket(null, "x", () => done++, "fold");
  advance(actor, 80);
  actor.stopPocket(() => back++);
  advance(actor, 10);
  assert.equal(actor.pocketMore(null, "y"), true);
  advance(actor, 240);
  assert.equal(back, 0);
  assert.equal(done, 1);
});

test("返しかけでつかまれたら、あとから返さない", () => {
  const actor = makeActor(createPlaceholderBody());
  let back = 0;
  actor.pocket(null, "x", undefined, "fold");
  advance(actor, 80);
  actor.stopPocket(() => back++);
  actor.grab(actor.x, actor.groundY - 50);
  advance(actor, 120);
  assert.equal(back, 0);
});

test("束は端をそろえてからたたむ。1 枚ならそろえない（提案3）", () => {
  const times = [1, 3].map((count) => {
    const actor = makeActor(createPlaceholderBody());
    actor.pocket(null, "x", undefined, "fold", count);
    let frames = 0;
    while (actor.pocketing && frames < 600) { actor.update(1 / 60); frames++; }
    return frames / 60;
  });
  assert.ok(Math.abs(times[1] - times[0] - 0.6) < 0.06, String(times));
});

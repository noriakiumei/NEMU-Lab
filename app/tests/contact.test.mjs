import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Object3D, Quaternion, Vector3 } from "three";
import { createServer } from "vite";

// 実行：app/ で `node --test tests/contact.test.mjs`
// 手と手・前腕と前腕が重なったら、表面で止める（src/characters/contact.ts）。実際のモデルでの答え合わせは scripts/contact/measure.mjs
const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());
const { HandContact } = await vite.ssrLoadModule("/src/characters/contact.ts");

const R = 0.01;
const DT = 1 / 60;

/** 腕と、板のような手（太さ R の棒 3 本）だけの体 */
function body() {
  const chest = new Object3D();
  chest.position.set(0.3, 1, 0);
  const bones = { chest };
  const hands = {};
  for (const [side, s] of [["left", 1], ["right", -1]]) {
    const add = (name, parent, x) => {
      const node = new Object3D();
      node.position.set(s * x, 0, 0);
      parent.add(node);
      return (bones[side + name] = node);
    };
    const upper = add("UpperArm", chest, 0.09);
    const hand = add("Hand", add("LowerArm", upper, 0.15), 0.15);
    hand.rotation.order = "XYZ";
    hands[side] = [-0.02, 0, 0.02].map((z) => ({ bone: `${side}Hand`, a: new Vector3(s * 0.01, 0, z), b: new Vector3(s * 0.08, 0, z), r: R }));
  }
  return { rig: { bones, hands, thigh: 0.3, shin: 0.3 }, chest };
}
/** 両腕を前へ出して、ひじから内へ曲げる。turn は、ひじの曲げ（ラジアン） */
function reach({ bones }, turn, lift = 0) {
  for (const [side, s] of [["left", 1], ["right", -1]]) {
    bones[`${side}UpperArm`].rotation.set(0, -s * 0.9, 0);
    bones[`${side}LowerArm`].rotation.set(0, -s * turn, s * lift);
    bones[`${side}Hand`].rotation.set(0, 0, 0);
  }
}
const world = (node) => { node.updateWorldMatrix(true, false); return node.getWorldPosition(new Vector3()); };
/** 両手の棒どうしの、いちばん深い重なり（細かく点を取って測る） */
function overlap({ bones, hands }) {
  const points = (side) => hands[side].flatMap(({ a, b }) => Array.from({ length: 29 }, (_, i) => {
    bones[`${side}Hand`].updateWorldMatrix(true, false);
    return bones[`${side}Hand`].localToWorld(a.clone().lerp(b, i / 28));
  }));
  const right = points("right");
  return Math.max(...points("left").map((p) => Math.max(...right.map((q) => 2 * R - p.distanceTo(q)))));
}
const wrists = ({ bones }) => [world(bones.leftHand), world(bones.rightHand)];
function run(rig, contact, frames, pose) {
  for (let n = 0; n < frames; n++) {
    pose(n);
    contact.apply(DT);
  }
}

test("手のひらどうしが重なっていたら、表面まで離す。手の向きと、腕の長さは変わらない", () => {
  const { rig } = body();
  const contact = new HandContact(rig);
  reach(rig, 1.48);
  assert.ok(overlap(rig) > 0.012, `はじめの重なり ${overlap(rig)}`);
  const turn = rig.bones.leftHand.getWorldQuaternion(new Quaternion());
  run(rig, contact, 60, () => reach(rig, 1.48));
  assert.ok(overlap(rig) < 0.001, `残った重なり ${overlap(rig)}`);
  assert.ok(overlap(rig) > -0.004, `離れすぎ ${overlap(rig)}`);
  assert.ok(rig.bones.leftHand.getWorldQuaternion(new Quaternion()).angleTo(turn) < 1e-3);
  assert.ok(Math.abs(world(rig.bones.leftLowerArm).distanceTo(world(rig.bones.leftHand)) - 0.15) < 1e-6);
});

test("重なっていない手は、動かさない", () => {
  const { rig } = body();
  const contact = new HandContact(rig);
  reach(rig, 0.3);
  const before = wrists(rig);
  run(rig, contact, 30, () => reach(rig, 0.3));
  wrists(rig).forEach((p, i) => assert.ok(p.distanceTo(before[i]) < 1e-6));
});

test("近づいて、重なって、離れるあいだ、手が 1 コマで飛ばない", () => {
  const { rig } = body();
  const contact = new HandContact(rig);
  const seen = [];
  run(rig, contact, 1, () => reach(rig, 0.4));
  for (let n = 0; n <= 180; n++) {
    reach(rig, 0.4 + 1.1 * Math.sin((Math.PI * n) / 180) ** 2);
    contact.apply(DT);
    seen.push(wrists(rig)[0]);
  }
  for (let n = 2; n < seen.length; n++) {
    const change = seen[n].clone().addScaledVector(seen[n - 1], -2).add(seen[n - 2]).length();
    assert.ok(change < 0.004, `${n} コマ目で ${change}`);
  }
  // 離れたあとは、動きが決めた場所へ戻っている
  const shown = seen.at(-1);
  reach(rig, 0.4);
  assert.ok(shown.distanceTo(wrists(rig)[0]) < 5e-4);
});

test("切ってあるとき・手の太さが分からないモデルでは、何もしない", () => {
  const { rig } = body();
  const off = new HandContact(rig);
  off.enabled = false;
  const none = new HandContact({ ...rig, hands: undefined });
  for (const contact of [off, none]) {
    reach(rig, 1.48);
    const before = wrists(rig);
    run(rig, contact, 10, () => reach(rig, 1.48));
    wrists(rig).forEach((p, i) => assert.ok(p.distanceTo(before[i]) < 1e-9));
  }
});

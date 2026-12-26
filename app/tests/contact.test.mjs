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

/** 太さ 0.1 の、まっすぐな筒の体。腕のつけ根は、筒の表面のすぐ内側（0.09） */
function withTorso() {
  const { rig, chest } = body();
  rig.torso = { low: -0.5, top: 0.3, rows: Array.from({ length: 41 }, () => new Float32Array(36).fill(0.1)), bones: [{ name: "chest", at: new Vector3() }] };
  return { rig, chest };
}
/** 左腕を真下へ下ろして、内へ angle だけ寄せる。右腕は、横へ離しておく。bend は、ひじを前へ曲げる角度 */
function hang({ bones }, angle, bend = 0) {
  for (const [side, s, a] of [["left", 1, angle], ["right", -1, -0.9]]) {
    bones[`${side}UpperArm`].rotation.set(0, 0, -s * (Math.PI / 2 + a));
    bones[`${side}LowerArm`].rotation.set(0, -s * bend, 0);
    bones[`${side}Hand`].rotation.set(0, 0, 0);
  }
}
/** 体の真ん中の軸から、左の手首までの横の長さ */
const across = (rig, chest) => {
  const p = wrists(rig)[0];
  return Math.hypot(p.x - chest.position.x, p.z - chest.position.z);
};

test("下ろした腕が体の中に入っていたら、腕ごと体の外へ開く。反対の腕は動かさない", () => {
  const { rig, chest } = withTorso();
  const contact = new HandContact(rig);
  hang(rig, 0.2);
  const other = wrists(rig)[1];
  assert.ok(across(rig, chest) < 0.06);
  run(rig, contact, 60, () => hang(rig, 0.2));
  assert.ok(across(rig, chest) > 0.095 && across(rig, chest) < 0.115, `手首 ${across(rig, chest)}`);
  assert.ok(wrists(rig)[1].distanceTo(other) < 1e-6);
});

test("体の外にある腕と、体を見ないように頼まれた腕（ポケットに入れる手）は、動かさない", () => {
  for (const [angle, on] of [[-0.3, true], [0.2, false]]) {
    const { rig } = withTorso();
    const contact = new HandContact(rig);
    hang(rig, angle);
    const before = wrists(rig);
    for (let n = 0; n < 30; n++) {
      hang(rig, angle);
      contact.apply(DT, true, on);
    }
    wrists(rig).forEach((p, i) => assert.ok(p.distanceTo(before[i]) < 1e-6, `${angle}`));
  }
});

test("腕が体を横切って戻るあいだ、手が 1 コマで飛ばない", () => {
  const { rig } = withTorso();
  const contact = new HandContact(rig);
  const seen = [];
  for (let n = 0; n <= 180; n++) {
    hang(rig, -0.3 + 0.6 * Math.sin((Math.PI * n) / 180) ** 2, 0.6);
    contact.apply(DT);
    seen.push(wrists(rig)[0]);
  }
  for (let n = 2; n < seen.length; n++) {
    const change = seen[n].clone().addScaledVector(seen[n - 1], -2).add(seen[n - 2]).length();
    assert.ok(change < 0.004, `${n} コマ目で ${change}`);
  }
});

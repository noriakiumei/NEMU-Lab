import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Matrix4, Object3D, Quaternion, Vector3 } from "three";
import { createServer } from "vite";

const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());
const { Cloth } = await vite.ssrLoadModule("/src/characters/cloth.ts");

const DT = 1 / 60;
const STILL = new Vector3();
const STAND = { drape: 0 };
const ROWS = 3;
const LENGTH = 0.11;
/** 列の向き（度。0 が前）。前の ±64 度のあいだが開いている */
const ANGLES = [64, 90, 120, 150, 180, 210, 240, 270, 296];

/** 腰と、体を囲む 9 列のすそと、棒の当たり判定を作る */
function build({ inner = [], outer = [], ground = [], thighs = [] } = {}) {
  const hips = new Object3D();
  hips.position.y = 0.7;
  const columns = ANGLES.map((angle) => {
    const a = (angle * Math.PI) / 180;
    const out = new Vector3(Math.sin(a), 0, Math.cos(a));
    const bones = [];
    let parent = hips;
    for (let i = 0; i <= ROWS; i++) {
      const bone = new Object3D();
      if (i === 0) bone.position.copy(out).multiplyScalar(0.14);
      else bone.position.set(0, -LENGTH, 0).addScaledVector(out, 0.02).setLength(LENGTH);
      parent.add(bone);
      bones.push(bone);
      parent = bone;
    }
    return bones;
  });
  const cloth = new Cloth(hips, columns, 0.014, { inner, outer, ground, thighs });
  const run = (seconds, mood = STAND, each = () => {}) => {
    for (let t = 0; t < seconds; t += DT) {
      each(t);
      hips.updateWorldMatrix(true, true);
      cloth.update(DT, STILL, mood);
    }
  };
  const place = (o) => new Vector3().setFromMatrixPosition(o.matrixWorld);
  return { hips, columns, cloth, run, place, tips: () => columns.map((c) => place(c[ROWS])) };
}
/** 横に長い棒。at へ動かせる */
function limb(at, half, radius) {
  const shape = { offset: half.clone().negate(), tail: half.clone(), radius };
  const collider = { colliderMatrix: new Matrix4(), shape };
  collider.move = (p) => collider.colliderMatrix.makeTranslation(p.x - half.x, p.y - half.y, p.z - half.z);
  collider.move(at);
  return collider;
}
const segmentDistance = (p, at, half) => {
  const d = p.clone().sub(at);
  const t = Math.max(-1, Math.min(1, d.dot(half) / half.lengthSq()));
  return d.addScaledVector(half, -t).length();
};

test("すそ：ただ立っているあいだは、モデルのままの形で止まっている", () => {
  const { run, tips } = build();
  run(DT);
  const before = tips();
  run(3);
  tips().forEach((p, i) => assert.ok(p.distanceTo(before[i]) < 0.002, `列 ${i} が ${p.distanceTo(before[i])} ずれた`));
});

test("すそ：列と列のあいだに脚を出しても、面の中に入らず、列が離れない", () => {
  const half = new Vector3(0, 0.12, 0);
  const leg = limb(new Vector3(0, 0.5, 0), half, 0.05);
  const { run, columns, place } = build({ inner: [leg] });
  run(0.5);
  // 後ろ（180 度）と、となり（150 度）の列のあいだへ、0.3 秒で足を出す
  const a = (165 * Math.PI) / 180;
  const to = new Vector3(Math.sin(a), 0, Math.cos(a)).multiplyScalar(0.17).setY(0.45);
  const at = new Vector3();
  run(1.5, STAND, (t) => leg.move(at.set(0, 0.5, 0).lerp(to, Math.min(1, t / 0.3))));
  const left = columns[3];
  const right = columns[4];
  for (let row = 1; row <= ROWS; row++) {
    const middle = place(left[row]).lerp(place(right[row]), 0.5);
    assert.ok(segmentDistance(middle, to, half) > 0.045, `${row} 段目の面が、脚に ${segmentDistance(middle, to, half)} まで入った`);
  }
  for (let c = 0; c + 1 < columns.length; c++) {
    for (let row = 1; row <= ROWS; row++) {
      const gap = place(columns[c][row]).distanceTo(place(columns[c + 1][row]));
      assert.ok(gap < 0.16, `${c}・${c + 1} 列目の ${row} 段目が ${gap} 離れた`);
    }
  }
});

test("すそ：骨の長さは、激しく動いても変わらず、値がこわれない", () => {
  const { hips, run, columns, place } = build();
  run(3, STAND, (t) => {
    hips.position.set(Math.sin(t * 20) * 0.3, 0.7 + Math.sin(t * 13) * 0.2, 0);
    hips.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), Math.sin(t * 9) * 2);
  });
  for (const column of columns) {
    for (let row = 1; row <= ROWS; row++) {
      const length = place(column[row]).distanceTo(place(column[row - 1]));
      assert.ok(Math.abs(length - LENGTH) < 1e-4, `長さ ${length}`);
    }
  }
});

test("すそ：体を前へ倒すと、体の向きについていかず、下へ垂れる", () => {
  const { hips, run, columns, place } = build();
  run(0.5);
  hips.quaternion.setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 2);
  run(3);
  const stiff = new Vector3(0, -1, 0).applyQuaternion(hips.getWorldQuaternion(new Quaternion()));
  const back = columns[4];
  const now = place(back[ROWS]).sub(place(back[0])).normalize();
  assert.ok(now.y < stiff.y - 0.3, `下向きの成分 ${now.y}`);
});

test("すそ：腰かけると、前と横の布が太ももの向きに沿う", () => {
  const hip = new Object3D();
  const knee = new Object3D();
  const other = new Object3D();
  const otherKnee = new Object3D();
  hip.position.set(0.06, 0.7, 0);
  knee.position.set(0.06, 0.7, 0.24);
  other.position.set(-0.06, 0.7, 0);
  otherKnee.position.set(-0.06, 0.7, 0.24);
  for (const o of [hip, knee, other, otherKnee]) o.updateMatrixWorld(true);
  const { run, columns, place } = build({ thighs: [[hip, knee], [other, otherKnee]] });
  run(3, { drape: 1 });
  const side = columns[1];
  assert.ok(place(side[1]).z - place(side[0]).z > LENGTH * 0.4, "横の布が前へ出ていない");
});

test("すそ：コマの間隔が乱れても、止まっている布はふるえない", () => {
  const { hips, cloth, tips } = build();
  const gaps = [1 / 60, 1 / 30, 1 / 144, 1 / 60, 0.1, 1 / 75];
  hips.updateWorldMatrix(true, true);
  cloth.update(DT, STILL, STAND);
  let last = tips();
  for (let i = 0; i < 300; i++) {
    hips.updateWorldMatrix(true, true);
    cloth.update(gaps[i % gaps.length], STILL, STAND);
    const now = tips();
    now.forEach((p, c) => assert.ok(p.distanceTo(last[c]) < 0.001));
    last = now;
  }
});

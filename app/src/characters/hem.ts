import {
  type VRM,
  VRMSpringBoneCollider,
  VRMSpringBoneColliderShapeCapsule,
  type VRMSpringBoneJoint,
} from "@pixiv/three-vrm";
import * as THREE from "three";
import { Cloth, type ClothLimb } from "./cloth";
import type { BoneName } from "./motion";

/** すそを 1 枚の布にするのに要る、骨の列の数。これより少なければ（しっぽなど）、VRM のゆれのまま動かす */
const CLOTH_COLUMNS = 6;
/** 脚の太さを測るときに見る範囲（骨の長さとの比。ひざ・足首・ももの付け根の広がりを除く） */
const LIMB_RANGE = [0.15, 0.85] as const;
/** 腕と手の太さ（モデルの長さ。すそを押しのけるときの、袖の布と手のひらの分） */
const FOREARM_RADIUS = 0.022;
const HAND_RADIUS = 0.018;

/**
 * すその骨の列を見つけて、1 枚の布（cloth.ts）にする。布にした骨は、VRM のゆれから外す。
 * 当てるもの：脚と足（太さは見た目のメッシュから測る）・腰、腕と手、足場と腰かけたふち（ground）。
 * すその骨が体を囲んでいないモデルなら、何も変えずに null を返す。もとの姿勢（T ポーズ）で呼ぶ
 */
export function hemCloth(loaded: VRM, joints: VRMSpringBoneJoint[], ground: VRMSpringBoneCollider[]): Cloth | null {
  const h = loaded.humanoid;
  const hips = h.getRawBoneNode("hips");
  const manager = loaded.springBoneManager;
  if (!hips || !manager) return null;
  const mine = new Map(joints.map((joint) => [joint.bone, joint]));
  const columns: THREE.Object3D[][] = [];
  for (const { bone } of joints) {
    if (bone.parent !== hips) continue;
    const column: THREE.Object3D[] = [];
    for (let o: THREE.Object3D | null | undefined = bone; o; o = mine.get(o)?.child) column.push(o);
    columns.push(column);
  }
  const length = columns[0]?.length ?? 0;
  if (columns.length < CLOTH_COLUMNS || length < 2 || columns.some((c) => c.length !== length)) return null;

  const scale = loaded.scene.getWorldScale(new THREE.Vector3()).x;
  const inner = new Set<VRMSpringBoneCollider>();
  for (const joint of joints) {
    for (const group of joint.colliderGroups) {
      for (const collider of group.colliders) if (!ground.includes(collider)) inner.add(collider);
    }
  }
  const outer: (VRMSpringBoneCollider & ClothLimb)[] = [];
  const thighs: [THREE.Object3D, THREE.Object3D][] = [];
  const addLimb = (from: BoneName, to: BoneName, radius: number) => {
    const bone = h.getRawBoneNode(from);
    const end = h.getRawBoneNode(to);
    if (!bone || !end) return;
    const tail = bone.worldToLocal(end.getWorldPosition(new THREE.Vector3()));
    const shape = new VRMSpringBoneColliderShapeCapsule({ offset: new THREE.Vector3(), tail, radius: radius * scale });
    const collider = Object.assign(new VRMSpringBoneCollider(shape), { shape });
    bone.add(collider);
    outer.push(collider);
  };
  for (const side of ["left", "right"] as const) {
    for (const [from, to] of [["UpperLeg", "LowerLeg"], ["LowerLeg", "Foot"]] as const) {
      const bone = h.getRawBoneNode(`${side}${from}`);
      const end = h.getRawBoneNode(`${side}${to}`);
      if (!bone || !end) continue;
      if (from === "UpperLeg") thighs.push([bone, end]);
      // モデルに入っている当たり判定は、見た目の脚より細いことがある
      const radius = limbRadius(loaded, bone, end);
      for (const { parent, shape } of inner) {
        if (parent === bone && shape instanceof VRMSpringBoneColliderShapeCapsule) shape.radius = Math.max(shape.radius, radius);
      }
    }
    addLimb(`${side}LowerArm`, `${side}Hand`, FOREARM_RADIUS);
    addLimb(`${side}Hand`, `${side}MiddleDistal`, HAND_RADIUS);
  }
  const limbs = [...inner].filter((c): c is VRMSpringBoneCollider & ClothLimb => "radius" in c.shape && "offset" in c.shape);
  const thickness = Math.max(...joints.map((joint) => joint.settings.hitRadius)) / scale;
  for (const joint of joints) manager.deleteJoint(joint);
  return new Cloth(hips, ringFromOpening(columns, hips), thickness, { inner: limbs, outer, ground, thighs });
}

/** 列を体のまわりの順に並べる。いちばん広く空いているところ（コートの前）を、始まりと終わりにする */
function ringFromOpening(columns: THREE.Object3D[][], hips: THREE.Object3D) {
  const order = columns
    .map((column) => {
      const p = hips.worldToLocal(column[0]!.getWorldPosition(new THREE.Vector3()));
      return { column, angle: Math.atan2(p.x, p.z) };
    })
    .sort((p, q) => p.angle - q.angle);
  let start = 0;
  let widest = -1;
  order.forEach(({ angle }, i) => {
    const before = order[(i + order.length - 1) % order.length]!.angle;
    const gap = (angle - before + 2 * Math.PI) % (2 * Math.PI);
    if (gap > widest) [widest, start] = [gap, i];
  });
  return [...order.slice(start), ...order.slice(0, start)].map((o) => o.column);
}

/** 脚の太さ（ワールドの長さ）：その骨に強くついている頂点の、骨の線からの距離。9 割が入る太さにする */
function limbRadius(loaded: VRM, bone: THREE.Object3D, end: THREE.Object3D): number {
  const a = bone.getWorldPosition(new THREE.Vector3());
  const line = end.getWorldPosition(new THREE.Vector3()).sub(a);
  const found: number[] = [];
  const v = new THREE.Vector3();
  loaded.scene.traverse((node) => {
    const mesh = node as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh) return;
    const own = mesh.skeleton.bones.indexOf(bone as THREE.Bone);
    if (own < 0) return;
    mesh.skeleton.update();
    const index = mesh.geometry.getAttribute("skinIndex");
    const weight = mesh.geometry.getAttribute("skinWeight");
    for (let i = 0; i < index.count; i++) {
      let w = 0;
      for (let k = 0; k < 4; k++) if (index.getComponent(i, k) === own) w += weight.getComponent(i, k);
      if (w <= 0.5) continue;
      mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld).sub(a);
      const t = v.dot(line) / line.lengthSq();
      if (t > LIMB_RANGE[0] && t < LIMB_RANGE[1]) found.push(v.addScaledVector(line, -t).length());
    }
  });
  found.sort((p, q) => p - q);
  return found[Math.floor(found.length * 0.9)] ?? 0;
}

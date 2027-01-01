import * as THREE from "three";
import { turnBone } from "./dance-pose";
import { addRotation, FINGER_CHAINS, type Pose, type Rig } from "./motion";

// 手を、決めた場所へ持っていく（手拍子・指を立てる・腕を上げて振る）。骨の決まりは motion.ts。
// 場所と向きは、胸から見て決める（x は体の左がプラス、y は上、z は前）。長さの単位は、肩から手首までの長さ。
// 体の大きさや腕の長さがちがっても、同じ形になる

export interface HandGoal {
  /** 手首の場所。横は体の真ん中から外へ（自分の側がプラス）、上は肩の高さから、前は肩から */
  out: number;
  up: number;
  front: number;
  /** ひじを張り出す向き（外・上・前） */
  elbow: readonly [number, number, number];
  /** 手のひらの向きと、指先の向き（外・上・前） */
  palm: readonly [number, number, number];
  fingers: readonly [number, number, number];
}

/** 腕が伸びきる手前で、ゆるめはじめる長さ（腕の長さとの比） */
const STRETCH = 0.08;

const target = new THREE.Vector3();
const dir = new THREE.Vector3();
const pole = new THREE.Vector3();
const upper = new THREE.Vector3();
const fore = new THREE.Vector3();
const rest = new THREE.Vector3();
const palm = new THREE.Vector3();
const fingers = new THREE.Vector3();
const cross = new THREE.Vector3();
const basis = new THREE.Matrix4();
const upperTurn = new THREE.Quaternion();
const foreTurn = new THREE.Quaternion();
const handTurn = new THREE.Quaternion();
const restTurn = new THREE.Quaternion();
const back = new THREE.Quaternion();

/** along（腕の先のほう）と、それに近い向きの normal（手のひら）を軸にした向き */
function facing(along: THREE.Vector3, normal: THREE.Vector3, out: THREE.Quaternion) {
  normal.addScaledVector(along, -normal.dot(along)).normalize();
  cross.crossVectors(along, normal);
  return out.setFromRotationMatrix(basis.makeBasis(along, normal, cross));
}

/** 胸から見た、肩の横の場所（T ポーズ） */
function shoulderX(rig: Rig, side: "left" | "right"): number {
  let x = 0;
  for (let node = rig.bones[`${side}UpperArm`] ?? null; node && node !== rig.bones.chest && node !== rig.bones.spine; node = node.parent) x += node.position.x;
  return Math.abs(x);
}

/** 手を goal へ、k（0〜1）だけ近づける */
export function reachHand(pose: Pose, rig: Rig, side: "left" | "right", goal: HandGoal, k: number) {
  const elbowBone = rig.bones[`${side}LowerArm`];
  const handBone = rig.bones[`${side}Hand`];
  if (k <= 0 || !elbowBone || !handBone) return;
  const s = side === "left" ? 1 : -1;
  const a = elbowBone.position.length();
  const b = handBone.position.length();
  const arm = a + b;
  target.set(s * (goal.out * arm - shoulderX(rig, side)), goal.up * arm, goal.front * arm);
  // 伸びきる手前からなめらかに頭打ちにする（伸びきったところで急に止めると、ひじがカクッとなる）
  const far = target.length();
  const ease = arm * STRETCH;
  const near = arm * 0.995 - ease;
  const d = Math.max(Math.abs(a - b) + arm * 0.05, far <= near ? far : near + ease * (1 - Math.exp((near - far) / ease)));
  dir.copy(target).normalize();
  pole.set(s * goal.elbow[0], goal.elbow[1], goal.elbow[2]);
  pole.addScaledVector(dir, -pole.dot(dir)).normalize();
  const cos = (a * a + d * d - b * b) / (2 * a * d);
  upper.copy(dir).multiplyScalar(cos).addScaledVector(pole, Math.sqrt(Math.max(0, 1 - cos * cos)));
  fore.copy(dir).multiplyScalar(d).addScaledVector(upper, -a).normalize();

  rest.set(s, 0, 0);
  upperTurn.setFromUnitVectors(rest, upper);
  // T ポーズの手のひらは下を向いている
  facing(rest, palm.set(0, -1, 0), restTurn).invert();
  facing(fore, palm.set(s * goal.palm[0], goal.palm[1], goal.palm[2]), foreTurn).multiply(restTurn);
  fingers.set(s * goal.fingers[0], goal.fingers[1], goal.fingers[2]).normalize();
  facing(fingers, palm.set(s * goal.palm[0], goal.palm[1], goal.palm[2]), handTurn).multiply(restTurn);

  turnBone(pose, `${side}UpperArm`, upperTurn, k);
  turnBone(pose, `${side}Hand`, handTurn.premultiply(back.copy(foreTurn).invert()), k);
  turnBone(pose, `${side}LowerArm`, foreTurn.premultiply(back.copy(upperTurn).invert()), k);
}

/** 指を曲げる角度（親指・ほかの指。つけ根から） */
const THUMB = [0.25, 0.65, 0.55];
const FINGER = [0.95, 1.2, 0.72];

/** 手をにぎる。k は 0〜1。index は、人差し指だけを曲げる度合い（0 で伸ばしたまま） */
export function curlFingers(pose: Pose, side: "left" | "right", k: number, index = k) {
  if (k <= 0 && index <= 0) return;
  const s = side === "left" ? 1 : -1;
  FINGER_CHAINS.forEach((chain, finger) => {
    const curl = finger === 1 ? index : k;
    chain.forEach((name, joint) => {
      const bend = (finger === 0 ? THUMB : FINGER)[joint]!;
      addRotation(pose, `${side}${name}`, 0, finger === 0 && joint === 0 ? s * 0.45 * curl : 0, -s * bend * curl);
    });
  });
}

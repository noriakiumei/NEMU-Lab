import * as THREE from "three";
import type { Groove } from "../character";
import { type Dance, danceAt, type DancePose, SHOULDER } from "../dance/dance";
import { type BodyShape, pushOut } from "./body-shape";
import type { GrooveResult } from "./groove-pose";
import { wander } from "./human-beat";
import { addRotation, type BoneName, FINGER_CHAINS, moveFoot, plantFeet, type Pose, type Rig, soleOf } from "./motion";

// 覚えた踊り（dance/dance.ts）を、ネムの体に当てはめる。骨の決まりは motion.ts。
//
// 人の動きをそのまま当てると、腕が短く・コートが厚く・頭が大きいネムでは、手が体に埋まったり、足が届かなかったりする。
// - 体：大きさをそろえて（AMP）、上限（MAX）でなめらかに止める
// - 脚：もも・すねの向きを覚えた踊りは、その向きをそのまま使う（けり上げ・ひざを曲げて上げる形が出る）。腰の高さは、低いほうの足が床につくように決める。
//   向きのない踊りは、足の場所から脚の形を計算する（前後と上だけ。横は少し）
// - 腕：体の太さを測ってあるモデル（body-shape.ts）は、手の場所を体つきに合わせて移し、手・ひじ・前腕を体と頭の外へ出してから、腕の形を解き直す。
//   測っていないモデルは、向きをそのまま使い、下ろした腕を体から離して、手だけを外へ押し出す
// - 頭：腰と胸が回っても、顔はだいたい前を向いたまま
// k（踊っている度合い）が 0 から 1 へ動くあいだに、立っている形から踊りの形へなめらかに移る

const AMP = { shift: 1.1, turn: 1, lean: 1, head: 0.9, foot: 1, lift: 1.1, down: 1 };
/** 脚の向きを覚えた踊りは、体ごと向きを変える（足を踏みかえる）ので、腰の向きを大きく使う */
const TURN = 1.3;
/** ひざを曲げた脚で、ひざの向きに合わせてももをひねる上限（ラジアン） */
const KNEE_TWIST = 1.2;
/** 腰の左右の傾きの上限（ラジアン） */
const TILT = 0.3;
const MAX = { shift: 0.18, yaw: 0.6, pitch: 0.36, roll: 0.32, twist: 0.45, head: 0.32, foot: 0.3, lift: 0.34, down: 0.28 };
/** 顔を前に残す度合い */
const FACE_FRONT = 0.75;
/** 下ろした腕が、体から離れている最小の度合い（上腕の向きの、外向きの成分）。手が前へ出ていれば、離さなくてよい */
const ARM_OUT = 0.36;
/** 上げた足のつま先を下げる角度の上限（ラジアン） */
const TOE = 0.45;
/** 手を入れない、コートの太さ（肩幅の半分との比。横・前後）と、その高さの上の端（腕の長さとの比。肩から下へ） */
const COAT = { side: 1.15, depth: 0.95, top: 0.3 };

/** 上限に近づくほど、なめらかに止める */
const soft = (v: number, max: number) => max * Math.tanh(v / max);

export interface DanceBody {
  /** 骨盤の真ん中から脚のつけ根までの横の長さ・足もとの真ん中から骨盤までの前後の長さ（メートル） */
  half: number;
  front: number;
  /** 体の真ん中から肩までと、腕の長さ（メートル） */
  shoulder: number;
  arm: number;
  /** 体と頭の太さ（測ってあるモデルだけ） */
  shape?: BodyShape;
}

const euler = new THREE.Euler();
const from = new THREE.Quaternion();
const to = new THREE.Quaternion();
const rest = new THREE.Vector3();
const back = new THREE.Quaternion();

/** 骨の角度を、いまの形から q へ k だけ近づける */
export function turnBone(pose: Pose, bone: BoneName, q: THREE.Quaternion, k: number) {
  const r = pose[bone] ?? (pose[bone] = new THREE.Vector3());
  from.setFromEuler(euler.set(r.x, r.y, r.z, "XYZ")).slerp(q, k);
  euler.setFromQuaternion(from, "XYZ");
  r.set(euler.x, euler.y, euler.z);
}

/** 上腕と前腕の向き（胸から見て）を、体に埋まらないように直す。side は体の左が 1、右が -1 */
export function fitArm(upper: THREE.Vector3, fore: THREE.Vector3, side: 1 | -1, body: DanceBody) {
  upper.normalize();
  fore.normalize();
  // 下ろした腕を、体から離す。前へ出した腕・上げた腕は、内側へも行ける
  const hanging = THREE.MathUtils.smoothstep(-upper.y, 0, 0.7) * (1 - THREE.MathUtils.smoothstep(upper.z, 0.3, 0.8));
  const least = -0.35 + (ARM_OUT + 0.35) * hanging;
  const out = side * upper.x;
  if (out < least) {
    const keep = Math.sqrt((1 - least * least) / Math.max(1e-6, 1 - out * out));
    upper.set(side * least, upper.y * keep, upper.z * keep);
  }
  // 手が、コートの太さの中に入っていたら、中心から外へ押し出す
  const half = body.arm / 2;
  const elbow = { x: side * body.shoulder + upper.x * half, y: upper.y * half, z: upper.z * half };
  const rx = body.shoulder * COAT.side;
  const rz = body.shoulder * COAT.depth;
  // 前腕の長さは変えられないので、押し出しては長さを合わせるのを、何回かくり返す
  for (let i = 0; i < 4; i++) {
    const x = elbow.x + fore.x * half;
    const y = elbow.y + fore.y * half;
    const z = elbow.z + fore.z * half;
    // 体の真ん中を通るときに向きが飛ばないよう、押し出す向きは、少し自分の側の前へ寄せる
    const px = x / rx + side * 0.15;
    const pz = z / rz + 0.25;
    const r = Math.hypot(px, pz);
    const low = THREE.MathUtils.smoothstep(-y / body.arm, COAT.top - 0.2, COAT.top);
    if (r >= 1 || low <= 0) return;
    const push = ((1 - r) / Math.max(r, 0.2)) * low;
    fore.set(x + px * push * rx - elbow.x, y - elbow.y, z + pz * push * rz - elbow.z).normalize();
  }
}

const S = new THREE.Vector3();
const P = new THREE.Vector3();
/** 両手の手首を、これより近づけない（腕の太さの何倍か） */
const HANDS_APART = 2.2;

/** 体の真ん中からの横の場所（腕の長さ = 1）を、モデルの体つきに移す：真ん中は真ん中へ、肩は肩へ。両手を合わせる所が、肩幅と腕の長さの比が違っても合う */
function acrossBody(x: number, body: DanceBody, shape: BodyShape, from: number): number {
  const long = shape.upper + shape.fore;
  const to = body.shoulder / long;
  return (Math.abs(x) < from ? x * (to / from) : Math.sign(x) * (to + Math.abs(x) - from)) * long;
}

/** 踊った人の手首の場所を、モデルの体つきに移した場所（両肩の真ん中から。メートル）。体の外へ出す前 */
function wristOnBody(out: THREE.Vector3, upper: THREE.Vector3, fore: THREE.Vector3, side: 1 | -1, body: DanceBody, shape: BodyShape, from: number): THREE.Vector3 {
  const long = shape.upper + shape.fore;
  return out.set(acrossBody(side * from + (upper.x + fore.x) / 2, body, shape, from), ((upper.y + fore.y) / 2) * long, ((upper.z + fore.z) / 2) * long);
}
const E = new THREE.Vector3();
const hint = new THREE.Vector3();
const probe = new THREE.Vector3();
const axis = new THREE.Vector3();

/** 肩 S から手首 P までを、上腕 a・前腕 b でつなぐ。ひじは、hint のある側へ出す。ひじの場所を E に入れる */
function bend(a: number, b: number, side: 1 | -1) {
  axis.copy(P).sub(S);
  const d = axis.length();
  axis.divideScalar(d || 1);
  const on = (a * a - b * b + d * d) / (2 * d || 1);
  const out = Math.sqrt(Math.max(0, a * a - on * on));
  hint.sub(S).addScaledVector(axis, -hint.dot(axis));
  // ひじの向きが決まらないとき（腕がまっすぐ）は、下と外へ
  if (hint.lengthSq() < 1e-8) hint.set(side * 0.5, -1, -0.3).addScaledVector(axis, -(side * 0.5 * axis.x - axis.y - 0.3 * axis.z));
  E.copy(S).addScaledVector(axis, on).addScaledVector(hint.normalize(), out);
}

/**
 * 上腕と前腕の向き（胸から見て）を、モデルの体つきに合わせて直す。from は、踊った人の「体の真ん中から肩まで」（腕の長さ = 1）。
 * 手の場所を移してから、手・ひじ・前腕の真ん中が体と頭の外に出るように、腕の形を解き直す
 */
export function fitArmToBody(upper: THREE.Vector3, fore: THREE.Vector3, side: 1 | -1, body: DanceBody, shape: BodyShape, from = SHOULDER, other?: THREE.Vector3) {
  upper.normalize();
  fore.normalize();
  const long = shape.upper + shape.fore;
  S.set(side * body.shoulder, 0, 0);
  hint.set(acrossBody(side * from + upper.x / 2, body, shape, from), (upper.y / 2) * long, (upper.z / 2) * long);
  wristOnBody(P, upper, fore, side, body, shape, from);
  // 両手が同じ所に来るとき（手を合わせる・重ねる）は、手 1 つぶん左右に分けて、手と手が重ならないようにする
  if (other) {
    const near = P.distanceTo(other);
    const gap = shape.arm * HANDS_APART;
    if (near < gap) P.x += side * (gap - near) * 0.5;
  }
  const reach = () => {
    const far = P.distanceTo(S);
    const want = THREE.MathUtils.clamp(far, long * 0.25, long * 0.985);
    if (far > 1e-6 && want !== far) P.sub(S).multiplyScalar(want / far).add(S);
  };
  for (let i = 0; i < 3; i++) {
    pushOut(shape, P, shape.arm, side);
    reach();
    bend(shape.upper, shape.fore, side);
    // ひじが中に入るなら、ひじを外へ出した側へ曲げ直す
    probe.copy(E);
    if (pushOut(shape, probe, shape.arm, side) > 0) {
      hint.copy(probe);
      bend(shape.upper, shape.fore, side);
    }
    // 前腕の真ん中が中を通るなら、手ごと外へ寄せて、もう一度
    probe.copy(E).add(P).multiplyScalar(0.5);
    const middle = probe.clone();
    if (pushOut(shape, probe, shape.arm, side) <= 0) break;
    P.add(probe.sub(middle).multiplyScalar(2));
    hint.copy(E);
  }
  reach();
  bend(shape.upper, shape.fore, side);
  upper.copy(E).sub(S).normalize();
  fore.copy(P).sub(E).normalize();
}

const upper = new THREE.Vector3();
const fore = new THREE.Vector3();
const other = new THREE.Vector3();

/**
 * 踊りから切り出した乗り方（stay）の、腕の形。元の振り付けは形と形のあいだで 1 回ずつ止まるので、前後の形をまぜて止まらずに通り抜け、
 * 前腕は上腕より、手首は前腕より遅れてついてくる。左右の腕も、少しだけずれる。体（腰・胸・頭）は元のまま
 */
function looseArms(dance: Dance, at: number): { d: DancePose; wrist: DancePose } {
  const mixed = (t: number) => {
    const out = {} as DancePose;
    for (const [off, w] of LOOSE) {
      const p = danceAt(dance, t + off);
      for (const key of Object.keys(p) as (keyof DancePose)[]) out[key] = (out[key] ?? 0) + p[key]! * w;
    }
    return out;
  };
  const d = {} as DancePose;
  const wrist = {} as DancePose;
  for (const [side, off] of [["left", SIDE_OFF], ["right", -SIDE_OFF]] as const) {
    const [now, late, later] = [mixed(at - off), mixed(at - off - FORE_LAG), mixed(at - off - FORE_LAG - HAND_LAG)];
    for (const axis of ["X", "Y", "Z"] as const) {
      d[`${side}Arm${axis}`] = now[`${side}Arm${axis}`];
      d[`${side}Fore${axis}`] = late[`${side}Fore${axis}`];
      wrist[`${side}Fore${axis}`] = later[`${side}Fore${axis}`];
    }
  }
  return { d, wrist };
}
/** まぜる形の時刻のずれ（踊りの拍）と重み */
const LOOSE = [[-0.2, 0.2], [0, 0.6], [0.2, 0.2]] as const;
const FORE_LAG = 0.06;
const HAND_LAG = 0.12;
/** 左右の腕のずれ（踊りの拍）。右が少し先 */
const SIDE_OFF = 0.04;

/** wrist は、手首の向きに使う少し前の形（なければ、手はまっすぐ） */
function poseArms(pose: Pose, d: DancePose, k: number, body: DanceBody, wrist?: DancePose, shoulder = SHOULDER) {
  const read = (name: "left" | "right") => {
    upper.set(d[`${name}ArmX`], d[`${name}ArmY`], d[`${name}ArmZ`]);
    fore.set(d[`${name}ForeX`], d[`${name}ForeY`], d[`${name}ForeZ`]);
    // 覚えたファイルが壊れていても、向きのない腕にしない
    return upper.lengthSq() >= 0.01 && fore.lengthSq() >= 0.01;
  };
  for (const [name, side] of [["left", 1], ["right", -1]] as const) {
    // 反対の手の場所（手と手が重ならないようにするのに使う）
    const far = body.shape && read(name === "left" ? "right" : "left") ? wristOnBody(other, upper.normalize(), fore.normalize(), -side as 1 | -1, body, body.shape, shoulder) : undefined;
    if (!read(name)) continue;
    if (body.shape) fitArmToBody(upper, fore, side, body, body.shape, shoulder, far);
    else fitArm(upper, fore, side, body);
    rest.set(side, 0, 0);
    to.setFromUnitVectors(rest, upper);
    const local = fore.clone().applyQuaternion(to.clone().invert());
    turnBone(pose, `${name}UpperArm`, to, k);
    turnBone(pose, `${name}LowerArm`, to.setFromUnitVectors(rest, local), k);
    to.identity();
    if (wrist) {
      // 前腕の少し前の向きのほうへ、手を残す
      const before = new THREE.Vector3(wrist[`${name}ForeX`], wrist[`${name}ForeY`], wrist[`${name}ForeZ`]).normalize();
      to.setFromUnitVectors(fore, before).slerp(back.identity(), 0.3);
      const world = new THREE.Quaternion().setFromUnitVectors(rest, upper).multiply(from.setFromUnitVectors(rest, local));
      to.premultiply(world.clone().invert()).multiply(world);
    }
    turnBone(pose, `${name}Hand`, to, k);
  }
}

/** 手の形。親指は手のひらへ寄せ、ほかの指は付け根・中・先の関節で曲げる（ラジアン） */
const CURL = { point: [0, 1.35, 1.45, 1.5], grip: [0.8, 0.85, 0.9, 0.95] } as const;
function poseFingers(pose: Pose, hands: Dance["hands"], k: number) {
  if (!hands) return;
  for (const [name, side] of [["left", 1], ["right", -1]] as const) {
    const [thumb, ...fingers] = FINGER_CHAINS;
    addRotation(pose, `${name}${thumb[1]}`, 0, -side * 0.5 * k, 0);
    fingers.forEach((chain, i) => chain.forEach((joint) => addRotation(pose, `${name}${joint}`, 0, 0, -side * CURL[hands][i]! * k)));
  }
}

/** 足と腰。体の動く量（メートル）を返す */
function poseLegs(pose: Pose, rig: Rig, d: DancePose, k: number, body: DanceBody): GrooveResult {
  const leg = rig.thigh + rig.shin;
  const x = soft(d.x * AMP.shift, MAX.shift) * k;
  const z = soft(d.z * AMP.shift, MAX.shift) * k;
  const feet = (["left", "right"] as const).map((side) => ({
    side,
    x: soft(d[`${side}FootX`] * AMP.foot, MAX.foot) * k - x,
    z: soft(d[`${side}FootZ`] * AMP.foot, MAX.foot) * k - z,
    up: soft(Math.max(0, d[`${side}FootY`]) * AMP.lift, MAX.lift) * k,
  }));
  // 両足が浮いていれば、跳んでいる
  const rise = Math.min(feet[0]!.up, feet[1]!.up);
  let down = Math.max(0, soft(d.down * AMP.down, MAX.down) * k + rise);
  for (const f of feet) {
    f.up -= rise;
    // 腰が高すぎて足が届かないときは、届くまで下げる
    down = Math.max(down, 1 - Math.sqrt(Math.max(0, 1 - f.x * f.x - f.z * f.z)) - f.up);
  }
  const sole = soleOf(rig);
  for (const f of feet) {
    const tilt = Math.asin(THREE.MathUtils.clamp(f.x, -0.7, 0.7));
    addRotation(pose, `${f.side}UpperLeg`, 0, 0, tilt);
    addRotation(pose, `${f.side}Foot`, 0, 0, -tilt);
    // 横へ傾けた脚は、その分だけ長く使う
    const up = 1 - (1 - f.up - down) / Math.cos(tilt);
    const toe = Math.min(TOE, Math.asin(Math.min(1, (f.up * leg * 0.8) / sole.toe)));
    moveFoot(pose, rig, f.side, f.z * leg, up * leg, toe);
  }
  const yaw = soft(d.yaw * AMP.turn, MAX.yaw) * k;
  addRotation(pose, "hips", 0, yaw, 0);
  // 腰が回っても、足は置いた場所に残す
  const more = plantFeet(pose, rig, body.half, body.front, 0, yaw);
  return { drop: down * leg + more, rise: rise * leg, shift: x * leg, slide: z * leg };
}

const thigh = new THREE.Vector3();
const shin = new THREE.Vector3();
const local = new THREE.Vector3();
const swing = new THREE.Quaternion();
const twist = new THREE.Quaternion();
const whole = new THREE.Quaternion();
const level = new THREE.Quaternion();
const DOWN = new THREE.Vector3(0, -1, 0);
const UP = new THREE.Vector3(0, 1, 0);
const FRONT = new THREE.Vector3(0, 0, 1);

/**
 * もも・すねの向きを覚えた踊りの、足と腰。向きをそのまま骨に写すので、横へのけり上げ・ひざを曲げて後ろへ上げる形が出る。
 * 腰の高さは、低いほうの足首が立っているときの高さに来るように決め、両足が浮いているぶんは跳ぶ
 */
function poseLegsByBones(pose: Pose, rig: Rig, d: DancePose, k: number, body: DanceBody): GrooveResult {
  const leg = rig.thigh + rig.shin;
  const front = rig.thighFront ?? 0;
  const back = rig.shinBack ?? 0;
  // 腰の向きを控えめにしたぶんは、脚を回して、見ている人から見た脚の向きを変えない
  const yaw = d.yaw - soft(d.yaw * AMP.turn, TURN);
  // 腰の左右の傾き：上げた脚の側の腰が上がる。脚と胴の向きは、傾けたぶんを戻して、見え方を変えない
  const tilt = soft(d.hipTilt ?? 0, TILT) * k;
  /** 立っているときの、脚のつけ根から足首までの深さ */
  const stand = rig.thigh * Math.cos(front) + rig.shin * Math.cos(back);
  const feet = (["left", "right"] as const).map((side) => {
    thigh.set(d[`${side}ThighX`] ?? 0, d[`${side}ThighY`] ?? -1, d[`${side}ThighZ`] ?? 0);
    shin.set(d[`${side}ShinX`] ?? 0, d[`${side}ShinY`] ?? -1, d[`${side}ShinZ`] ?? 0);
    // 覚えたファイルが壊れていても、向きのない脚にしない
    if (thigh.lengthSq() < 0.01) thigh.copy(DOWN);
    if (shin.lengthSq() < 0.01) shin.copy(DOWN);
    thigh.normalize().applyAxisAngle(UP, yaw);
    shin.normalize().applyAxisAngle(UP, yaw);
    const deep = -(rig.thigh * thigh.y + rig.shin * shin.y) - (side === "left" ? 1 : -1) * body.half * Math.sin(tilt);
    thigh.applyAxisAngle(FRONT, -tilt);
    shin.applyAxisAngle(FRONT, -tilt);
    // もも：立っているときの向きから、覚えた向きへ。ひざを曲げているときは、すねが後ろへ折れる向きに、ももをひねる
    rest.set(0, -Math.cos(front), Math.sin(front));
    swing.setFromUnitVectors(rest, thigh);
    local.copy(shin).applyQuaternion(whole.copy(swing).invert());
    const bent = THREE.MathUtils.smoothstep(Math.hypot(local.x, local.z), 0.1, 0.45);
    const turn = THREE.MathUtils.clamp(Math.atan2(-local.x, Math.max(-local.z, 0) + 0.15), -KNEE_TWIST, KNEE_TWIST) * bent;
    swing.multiply(twist.setFromAxisAngle(rest, -turn));
    // すね：ももから見た向きへ
    local.copy(shin).applyQuaternion(whole.copy(swing).invert());
    rest.set(0, -Math.cos(back), -Math.sin(back));
    twist.setFromUnitVectors(rest, local);
    turnBone(pose, `${side}UpperLeg`, swing, k);
    turnBone(pose, `${side}LowerLeg`, twist, k);
    // 足の裏：床の近くでは床と平行に（腰を傾けたぶんも戻す）。上げた足は、半分だけすねについて行く
    whole.copy(swing).multiply(twist).invert().multiply(level.setFromAxisAngle(FRONT, -tilt));
    return { side, deep, level: whole.clone() };
  });
  const low = Math.max(feet[0]!.deep, feet[1]!.deep);
  for (const f of feet) {
    const lifted = THREE.MathUtils.smoothstep((low - f.deep) / leg, 0.03, 0.2);
    turnBone(pose, `${f.side}Foot`, f.level.slerp(twist.identity(), lifted * 0.5), k);
  }
  const x = soft(d.x * AMP.shift, MAX.shift) * k;
  const z = soft(d.z * AMP.shift, MAX.shift) * k;
  const rise = soft(Math.max(0, Math.min(d.leftFootY, d.rightFootY)) * AMP.lift, MAX.lift) * k;
  addRotation(pose, "hips", 0, soft(d.yaw * AMP.turn, TURN) * k, tilt);
  addRotation(pose, "spine", 0, 0, -tilt / 2);
  addRotation(pose, "chest", 0, 0, -tilt / 2);
  // 腰が傾いて、立っている側の腰が下がるぶんは、腰を上げる（足が床に沈まない）
  return { drop: Math.max(0, stand - low) * k, rise: rise * leg + Math.max(0, low - stand) * k, shift: x * leg, slide: z * leg };
}

/** 脚の向きも覚えた踊りか */
const hasLegs = (d: DancePose) => d.leftThighY !== undefined && d.rightThighY !== undefined;

/** 踊りから切り出した乗り方（stay）の、腰の動く量（メートル）とひねり。足は床につけたままにするので、脚の形は groove-pose.ts がほかの乗り方と一緒に決める */
export function partHips(groove: Groove, leg: number): { down: number; x: number; z: number; yaw: number } {
  const now = groove.dance;
  if (!now?.stay) return { down: 0, x: 0, z: 0, yaw: 0 };
  const d = danceAt(now.dance, now.at);
  const k = now.k * leg;
  return {
    down: Math.max(0, soft(d.down * AMP.down, MAX.down)) * k,
    x: soft(d.x * AMP.shift, MAX.shift) * k,
    z: soft(d.z * AMP.shift, MAX.shift) * k,
    yaw: soft(d.yaw * AMP.turn, MAX.yaw) * now.k,
  };
}

/** 踊りの形を、ポーズに足す。腰かけているとき（legs が 0）は、上半身を揺らすだけ（手はふちについたまま） */
export function poseDance(pose: Pose, rig: Rig, groove: Groove, body: DanceBody): GrooveResult {
  const out: GrooveResult = { drop: 0, rise: 0, shift: 0, slide: 0 };
  const now = groove.dance;
  if (!now || now.k <= 0) return out;
  const { k } = now;
  const d = danceAt(now.dance, now.at);
  const legs = groove.legs > 0;
  const bones = hasLegs(d) && !now.stay;
  if (legs && !now.stay) Object.assign(out, bones ? poseLegsByBones(pose, rig, d, k, body) : poseLegs(pose, rig, d, k, body));
  const small = legs ? 1 : 0.6;
  const yaw = legs ? soft(d.yaw * AMP.turn, bones ? TURN : MAX.yaw) : 0;
  const twist = soft(d.twist * AMP.turn, MAX.twist) * small;
  const pitch = soft(d.pitch * AMP.lean, MAX.pitch) * small;
  const roll = soft(d.roll * AMP.lean, MAX.roll) * small;
  addRotation(pose, "spine", pitch * 0.5 * k, twist * 0.5 * k, -roll * 0.5 * k);
  addRotation(pose, "chest", pitch * 0.5 * k, twist * 0.5 * k, -roll * 0.5 * k);
  addRotation(
    pose,
    "head",
    (soft(d.headPitch * AMP.head, MAX.head) - pitch * 0.4) * k,
    -(yaw + twist) * FACE_FRONT * k,
    (-soft(d.headRoll * AMP.head, MAX.head) + roll * 0.3) * k,
  );
  if (legs) {
    const loose = now.stay ? looseArms(now.dance, now.at + 0.03 * wander(groove.beat, 23, 2)) : null;
    poseArms(pose, loose?.d ?? d, k, body, loose?.wrist, now.dance.shoulder);
    poseFingers(pose, now.dance.hands, k);
  }
  return out;
}

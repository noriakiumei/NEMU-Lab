import * as THREE from "three";

// NEMU. の動きは、コードで骨を回して作る（動きのファイル VRMA は使わない）。
// 決めた理由は docs/decisions/008-motion-by-code.md。

export const TYPING_FINGERS = ["Index", "Middle", "Ring", "Little"] as const;
/** 動かす骨。名前は VRM の humanoid の骨と同じ */
export const FINGER_CHAINS = [
  ["ThumbMetacarpal", "ThumbProximal", "ThumbDistal"],
  ["IndexProximal", "IndexIntermediate", "IndexDistal"],
  ["MiddleProximal", "MiddleIntermediate", "MiddleDistal"],
  ["RingProximal", "RingIntermediate", "RingDistal"],
  ["LittleProximal", "LittleIntermediate", "LittleDistal"],
] as const;

export const BONES = [
  "hips",
  "spine",
  "chest",
  "neck",
  "head",
  "leftShoulder",
  "rightShoulder",
  "leftUpperArm",
  "leftLowerArm",
  "rightUpperArm",
  "rightLowerArm",
  "leftHand",
  "rightHand",
  ...(["left", "right"] as const).flatMap((side) =>
    FINGER_CHAINS.flatMap((chain) => chain.map((joint) => `${side}${joint}` as const)),
  ),
  "leftUpperLeg",
  "leftLowerLeg",
  "rightUpperLeg",
  "rightLowerLeg",
  "leftFoot",
  "rightFoot",
  "leftToes",
  "rightToes",
] as const;
export type BoneName = (typeof BONES)[number];

/**
 * 体の骨。VRM の正規化した骨と同じ決まりにする：T ポーズで回転が 0、回す軸は体の向きにそろう（正面は +z、上は +y）。
 * 仮の体（placeholder.ts）も同じ決まりで作ってあるので、同じ動きのコードで動く。
 *
 * - 右腕は T ポーズで -x（画面の左）、左腕は +x を向く。z で回すと上下に、x で回すと前後に振れる
 * - 脚は真下を向く。x をマイナスに回すと前へ上がり、ひざ（LowerLeg）はプラスに回すと後ろへ曲がる
 * - 背骨（spine）は x をプラスに回すと前にかがむ
 * - 足（Foot）は x をプラスに回すとつま先が下がる（かかとが上がる）
 */
export interface Rig {
  bones: Partial<Record<BoneName, THREE.Object3D>>;
  /** ももとすねの長さ（メートル）。しゃがんでも足が床から離れないよう、腰を下げる量を計算するのに使う */
  thigh: number;
  shin: number;
  /** T ポーズで、ももが前へ傾いている角度（ラジアン。ひざが脚のつけ根より前にある分）。まっすぐなら省く */
  thighFront?: number;
  /** T ポーズで、すねが後ろへ傾いている角度（ラジアン。足首がひざより後ろにある分）。まっすぐなら省く */
  shinBack?: number;
  /**
   * 靴の形（メートル。T ポーズで測る）：足首からつま先の先までの長さ（toe）、足首からかかとの後ろの端までの長さ（heel）、
   * 足首の高さ（ankle）。省くと、脚の長さからの目安を使う
   */
  sole?: { toe: number; heel: number; ankle: number };
  /** 首に掛けたヘッドホン（あるモデルだけ） */
  headphones?: import("./headphones").HeadphoneRig;
  /** 体つきに合わせた腕の形（決めたキャラだけ。arm-fit.ts） */
  armFit?: import("./arm-fit").ArmFit;
  /** 手と指の太さ（測れるモデルだけ。contact.ts）。手と手が重ならないようにするのに使う */
  hands?: import("./contact").HandShape;
  /** 腰から肩の下までの、服を含めた太さ（測れるモデルだけ。torso.ts）。手と腕が体に入らないようにするのに使う */
  torso?: import("./torso").TorsoShape;
  /** 口のまわりの頂点（gesture/surface.ts）。口をおさえる手の行き先に使う */
  mouth?: readonly import("./gesture/surface").MouthPart[];
}

/** 骨の角度（ラジアン。x・y・z の順に回す）。入っていない骨は T ポーズのまま */
export type Pose = Partial<Record<BoneName, THREE.Vector3>>;

/** 骨の角度を足す */
export function addRotation(pose: Pose, bone: BoneName, x: number, y: number, z: number) {
  const r = pose[bone] ?? (pose[bone] = new THREE.Vector3());
  r.x += x;
  r.y += y;
  r.z += z;
}

/** ポーズを骨に当てる。ポーズにない骨は T ポーズに戻す */
export function applyPose(rig: Rig, pose: Pose) {
  for (const name of BONES) {
    const node = rig.bones[name];
    const r = pose[name];
    if (node) node.rotation.set(r?.x ?? 0, r?.y ?? 0, r?.z ?? 0);
  }
}

/**
 * ひざを曲げる。amount は 0（立っている）〜 1（いちばん深くしゃがむ）。
 * 足が腰の真下に残るように、もも・すねの角度を決める。腰が下がる量（メートル）を返す。
 * flat にすると、足の裏を床と平行のままにする（つま先が床に沈まない）。
 * そのときは、足首が前後にずれず、足が床から浮かないよう、もも・すねのもとの傾き（thighFront・shinBack）も入れて計算する
 */
export function bendLegs(pose: Pose, rig: Rig, amount: number, flat = false): number {
  if (amount <= 0) return 0;
  const a = amount * 1.15; // ももを前に上げる角度
  const front = flat ? (rig.thighFront ?? 0) : 0;
  const back = flat ? (rig.shinBack ?? 0) : 0;
  // ひざが前へ出る長さ。その分だけ、すねを後ろに傾ける（b）
  const knee = rig.thigh * (Math.sin(front + a) - Math.sin(front));
  const b = Math.asin(Math.min(1, Math.sin(back) + knee / rig.shin)) - back;
  for (const side of ["left", "right"] as const) {
    addRotation(pose, `${side}UpperLeg`, -a, 0, 0);
    addRotation(pose, `${side}LowerLeg`, a + b, 0, 0);
    if (flat) addRotation(pose, `${side}Foot`, -b, 0, 0);
  }
  // 前にかがんでバランスをとり、顔は前に向けたまま
  addRotation(pose, "spine", amount * 0.45, 0, 0);
  addRotation(pose, "head", -amount * 0.3, 0, 0);
  return rig.thigh * (Math.cos(front) - Math.cos(front + a)) + rig.shin * (Math.cos(back) - Math.cos(back + b));
}

/** q を to のほうへ t だけ回す（slerp と違い、近い回り道を選び直さない） */
export function turnToward(q: THREE.Quaternion, to: THREE.Quaternion, t: number) {
  const angle = Math.acos(Math.max(-1, Math.min(1, q.dot(to))));
  const sin = Math.sin(angle);
  const [a, b] = sin < 0.01 ? [1 - t, t] : [Math.sin((1 - t) * angle) / sin, Math.sin(t * angle) / sin];
  q.set(q.x * a + to.x * b, q.y * a + to.y * b, q.z * a + to.z * b, q.w * a + to.w * b).normalize();
}

/** 靴の形の目安（脚の長さとの比）：足首からつま先の先まで、足首からかかとの後ろの端まで、足首の高さ */
const TOE_PER_LEG = 0.25;
const HEEL_PER_LEG = 0.14;
const ANKLE_PER_LEG = 0.2;

/** 靴の形（メートル）。モデルから測ってあればそれを、なければ脚の長さからの目安を返す */
export function soleOf(rig: Rig): NonNullable<Rig["sole"]> {
  const leg = rig.thigh + rig.shin;
  return rig.sole ?? { toe: leg * TOE_PER_LEG, heel: leg * HEEL_PER_LEG, ankle: leg * ANKLE_PER_LEG };
}

/**
 * 片方の足首を、立っているときの場所から前へ forward・上へ up メートル動かし、足の裏を pitch ラジアン傾ける
 * （プラスでつま先が下がる。0 なら床と平行）。もも・すねの角度は、足首がその場所に来るように決める
。
 * soft は、脚が伸びきる手前からなめらかに頭打ちにする長さ（脚の長さとの比。0 なら伸びきるまでそのまま）
 */
export function moveFoot(pose: Pose, rig: Rig, side: "left" | "right", forward: number, up: number, pitch: number, soft = 0) {
  const front = rig.thighFront ?? 0;
  const back = rig.shinBack ?? 0;
  // 脚のつけ根から見た足首の場所（z は前、y は下がプラス）
  const z = forward + rig.thigh * Math.sin(front) - rig.shin * Math.sin(back);
  const y = rig.thigh * Math.cos(front) + rig.shin * Math.cos(back) - up;
  const leg = rig.thigh + rig.shin;
  const room = leg * soft;
  const reach = Math.hypot(z, y);
  const d = room > 0 && reach > leg - room ? leg - room * Math.exp((leg - room - reach) / room) : Math.min(reach, leg);
  const cos = (rig.thigh * rig.thigh + d * d - rig.shin * rig.shin) / (2 * rig.thigh * d);
  // lean：ももが、真下から前へ傾く角度。a：ももを、立っているときより前へ上げる角度。b：すねが、立っているときより後ろへ傾く角度
  const lean = Math.atan2(z, y) + Math.acos(Math.min(1, Math.max(-1, cos)));
  const a = lean - front;
  const b = Math.atan2(rig.thigh * Math.sin(lean) - z, y - rig.thigh * Math.cos(lean)) - back;
  addRotation(pose, `${side}UpperLeg`, -a, 0, 0);
  addRotation(pose, `${side}LowerLeg`, a + b, 0, 0);
  // すねが後ろへ傾いた分（b）を戻してから、足の裏を傾ける
  addRotation(pose, `${side}Foot`, pitch - b, 0, 0);
}

/**
 * かかとを床につけたまま、つま先を lift ラジアン上げる（つま先でトントンするとき）。
 * 足は、立っているときより forward メートル前に置く。かかとが床の上で動かないよう、足首の場所を合わせる
 */
export function liftToe(pose: Pose, rig: Rig, side: "left" | "right", forward: number, lift: number) {
  const { heel, ankle } = soleOf(rig);
  const c = Math.cos(lift);
  const s = Math.sin(lift);
  moveFoot(pose, rig, side, forward + heel * (c - 1) - ankle * s, heel * s + ankle * (c - 1), -lift);
}

/**
 * 両足でつま先立ちになる：つま先の先を床につけたまま、かかとを angle ラジアン上げる。体が浮く量（メートル）を返す
 */
export function tiptoe(pose: Pose, rig: Rig, angle: number): number {
  const { toe, ankle } = soleOf(rig);
  addRotation(pose, "leftFoot", angle, 0, 0);
  addRotation(pose, "rightFoot", angle, 0, 0);
  return toe * Math.sin(angle) - ankle * (1 - Math.cos(angle));
}

/**
 * 体重を片足に乗せかえる：両足を床に置いたまま、腰を横へ x メートル動かす（プラスで体の左へ）。
 * 床を底辺、両脚を辺とした形の頂点（腰）が、床と平行に動く。両脚を同じ角度だけ横へ傾け、足の裏は床と平行のままにする。
 * 体重が乗っていないほうの足は、つま先を床につけたまま、かかとを heel メートルだけ浮かす（その分だけ、ひざがゆるむ）。
 * 体そのものを横へ動かすのは、呼ぶ側の仕事。腰が下がる量（メートル）を返す
 */
export function shiftWeight(pose: Pose, rig: Rig, x: number, heel: number): number {
  const leg = rig.thigh + rig.shin;
  const tilt = Math.asin(Math.min(1, Math.max(-1, x / leg)));
  for (const side of ["left", "right"] as const) {
    // z をマイナスに回すと、脚の下の端が体の右（-x）へ行く（腰が左へ動いた分、足を元の場所に残す）
    addRotation(pose, `${side}UpperLeg`, 0, 0, -tilt);
    addRotation(pose, `${side}Foot`, 0, 0, tilt);
  }
  if (heel > 0 && x !== 0) {
    // つま先を中心に、かかとを heel だけ浮かす足の角度（toe）。足首は、その分だけ真上に上げる（ひざがゆるむ）
    const sole = soleOf(rig);
    const toe = Math.asin(Math.min(1, heel / (sole.toe + sole.heel)));
    moveFoot(pose, rig, x > 0 ? "right" : "left", 0, sole.toe * Math.sin(toe), toe);
  }
  return leg * (1 - Math.cos(tilt));
}

const Y_AXIS = new THREE.Vector3(0, 1, 0);
const euler_ = new THREE.Euler();
const shape_ = new THREE.Quaternion();
const fix_ = new THREE.Quaternion();
const back_ = new THREE.Quaternion();

/**
 * 体の向きを変えても、両足を床の元の場所に、元の向きのまま残す（きょろきょろで上半身をひねるとき、足が床の上で回らないように）。
 * 体全体は、足もとの真ん中を通る縦の軸で yaw だけ回り、腰の骨はさらに twist だけ回っているとする（ラジアン。プラスで体の左へ向く）。
 * half は骨盤の真ん中から脚のつけ根までの横の長さ、front は足もとの真ん中から骨盤までの前後の長さ（メートル）。
 * 脚を、これまでに決めた形（ひざの曲げ、横への傾き）のまま、つけ根でひねり戻す。つけ根が動いた分だけ脚を前後・左右に傾けて、
 * 足首を元の場所へ戻す。ほかの脚の動きを全部足したあとに呼ぶ。腰が下がる量（メートル）を返す
 */
export function plantFeet(pose: Pose, rig: Rig, half: number, front: number, yaw: number, twist: number): number {
  const turn = yaw + twist;
  if (turn === 0) return 0;
  const leg = rig.thigh + rig.shin;
  const unit = (v: number) => Math.min(1, Math.max(-1, v));
  let drop = 0;
  for (const [side, sign] of [
    ["left", 1],
    ["right", -1],
  ] as const) {
    // 脚のつけ根の場所（上から見た x・z。足もとの真ん中から）。腰の骨が回ってから、体全体が回る
    const x = sign * half * Math.cos(twist);
    const z = front - sign * half * Math.sin(twist);
    const dx = sign * half - (x * Math.cos(yaw) + z * Math.sin(yaw));
    const dz = front - (-x * Math.sin(yaw) + z * Math.cos(yaw));
    // ひねり戻した脚は、画面の向きにそろう。x をマイナスに回すと足首が前へ、z をプラスに回すと体の左へ動く
    const pitch = -Math.asin(unit(dz / leg));
    const tilt = Math.asin(unit(dx / leg));
    const r = pose[`${side}UpperLeg`] ?? (pose[`${side}UpperLeg`] = new THREE.Vector3());
    shape_.setFromEuler(euler_.set(r.x, r.y, r.z, "XYZ"));
    fix_.setFromEuler(euler_.set(pitch, 0, tilt, "XYZ"));
    back_.setFromAxisAngle(Y_AXIS, -turn);
    euler_.setFromQuaternion(shape_.premultiply(fix_).premultiply(back_), "XYZ");
    r.set(euler_.x, euler_.y, euler_.z);
    // 足の裏は床と平行に、つま先は元の向きのまま
    addRotation(pose, `${side}Foot`, -pitch, 0, -tilt);
    drop = Math.max(drop, leg * (1 - Math.cos(pitch) * Math.cos(tilt)));
  }
  return drop;
}

/**
 * 深くしゃがむ：ももを前へ thigh、すねを前へ shin だけ傾ける（ラジアン）。足の裏は床につけたままにする（かかとを上げない）。
 * 腰は足首より後ろへ下がる。腰が下がる量（drop）と、後ろへ下がる量（back）を返す（メートル）。
 * 足を動かさないよう、呼ぶ側が体を back だけ後ろへずらす
 */
export function squatLegs(pose: Pose, rig: Rig, thigh: number, shin: number): { drop: number; back: number } {
  for (const side of ["left", "right"] as const) {
    addRotation(pose, `${side}UpperLeg`, -thigh, 0, 0);
    addRotation(pose, `${side}LowerLeg`, thigh + shin, 0, 0);
    addRotation(pose, `${side}Foot`, -shin, 0, 0);
  }
  return {
    drop: rig.thigh * (1 - Math.cos(thigh)) + rig.shin * (1 - Math.cos(shin)),
    back: rig.thigh * Math.sin(thigh) - rig.shin * Math.sin(shin),
  };
}

/**
 * 歩く動きを足す。phase は足の運びの進み（ラジアン。π で1歩）、weight は 0〜1 の歩いている度合い。
 * 腰が上下する量（メートル。下がる向き）を返す
 */
export function walkPose(pose: Pose, phase: number, weight: number): number {
  if (weight <= 0) return 0;
  const s = Math.sin(phase);
  const c = Math.cos(phase);
  const w = weight;
  // 脚を前後に振る。前に振り出している脚のひざを曲げる
  addRotation(pose, "leftUpperLeg", -0.55 * s * w, 0, 0);
  addRotation(pose, "rightUpperLeg", 0.55 * s * w, 0, 0);
  addRotation(pose, "leftLowerLeg", (0.15 + 0.8 * Math.max(0, c)) * w, 0, 0);
  addRotation(pose, "rightLowerLeg", (0.15 + 0.8 * Math.max(0, -c)) * w, 0, 0);
  // 腕は脚と逆に振る
  addRotation(pose, "leftUpperArm", 0.5 * s * w, 0, 0);
  addRotation(pose, "rightUpperArm", -0.5 * s * w, 0, 0);
  // ひじを曲げる（右腕は y をプラス、左腕はマイナスに回すと前に曲がる）
  addRotation(pose, "leftLowerArm", 0, -0.4 * w, 0);
  addRotation(pose, "rightLowerArm", 0, 0.4 * w, 0);
  // 腰を少しひねり、前に傾ける
  addRotation(pose, "hips", 0, 0.12 * s * w, 0);
  addRotation(pose, "spine", 0.08 * w, -0.12 * s * w, 0);
  // 脚が開いたときに腰が下がる
  return 0.03 * w * Math.abs(s);
}

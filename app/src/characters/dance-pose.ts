import * as THREE from "three";
import type { Groove } from "../character";
import { type Dance, danceAt, type DancePose, HANDS_TOUCH, heelBob, PER_BEAT, SHOULDER } from "../dance/dance";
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

/** leap は、脚の向きを覚えた踊りの跳ぶ高さ。体の小さいモデルでも跳んだと分かるように、少し大きくする */
const AMP = { shift: 1.1, turn: 1, lean: 1, head: 0.9, foot: 1, lift: 1.1, leap: 1.3, down: 1 };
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

/** 腕と脚の動きで、これより速い往復（Hz）は弱める。人の関節は重さのあるばねなので、これより速くは行き来しない */
const EASE = 4.2;
/** 手を打つ・合わせる瞬間の腕は、もう少し速い動きまで残す（打つところで、手が離れて見えないように） */
const EASE_CLAP = 7;
/** 平らにするときに、1 拍を区切る数 */
const EASE_PER_BEAT = 16;
/** 脚を伸びきらせない（脚の長さのこの割合まで）。伸びきる手前では、腰や足が少し動くだけで、ひざの角度が大きく変わる */
const SOFT_KNEE = 0.985;

interface Eased {
  key: string;
  /** 区切りごとの値。使うところだけ作る */
  rows: (number[] | undefined)[];
}
const eased = { arm: new WeakMap<Dance, Eased>(), leg: new WeakMap<Dance, Eased>() };

/**
 * 踊りの at 拍めの値を、前後の値と混ぜて平らにする（踊りは前もって分かっているので、先の値も使える。遅れない）。
 * 重みは 2G(σ) − G(√2σ)：ゆっくりの動きの大きさを変えずに、速いふるえだけを弱める。quats は、値の並びのうち、四元数の始まる場所（符号をそろえて混ぜる）
 */
function ease(part: keyof typeof eased, dance: Dance, at: number, key: string, quats: readonly number[], make: (at: number) => number[], hz = EASE): number[] {
  let kept = eased[part].get(dance);
  if (kept?.key !== key) eased[part].set(dance, (kept = { key, rows: [] }));
  const { rows } = kept;
  const n = dance.beats * EASE_PER_BEAT;
  const row = (i: number) => (rows[((i % n) + n) % n] ??= make((((i % n) + n) % n) / EASE_PER_BEAT));
  const s = at * EASE_PER_BEAT;
  const middle = Math.round(s);
  const sigma = ((1.567 / (2 * Math.PI * hz)) * dance.bpm * EASE_PER_BEAT) / 60;
  const wide = Math.ceil(sigma * 4);
  const near = row(middle);
  const out = near.map(() => 0);
  let sum = 0;
  for (let i = middle - wide; i <= middle + wide; i++) {
    const x = ((i - s) / sigma) ** 2;
    const w = 2 * Math.exp(-x / 2) - Math.exp(-x / 4) / Math.SQRT2;
    const values = row(i);
    sum += w;
    const flip = quats.map((q) => values[q]! * near[q]! + values[q + 1]! * near[q + 1]! + values[q + 2]! * near[q + 2]! + values[q + 3]! * near[q + 3]! < 0);
    values.forEach((v, k) => {
      const q = quats.findIndex((from) => k >= from && k < from + 4);
      out[k]! += q >= 0 && flip[q] ? -v * w : v * w;
    });
  }
  for (let k = 0; k < out.length; k++) out[k]! /= sum;
  for (const q of quats) {
    const long = Math.hypot(out[q]!, out[q + 1]!, out[q + 2]!, out[q + 3]!) || 1;
    for (let k = q; k < q + 4; k++) out[k]! /= long;
  }
  return out;
}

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
 * 手の場所を移してから、手・ひじ・前腕の真ん中が体と頭の外に出るように、腕の形を解き直す。
 * other は反対の手の場所（重ならないように分ける）、pair は両手をひと組として置く所と、そこへ寄せる度合い
 */
export function fitArmToBody(upper: THREE.Vector3, fore: THREE.Vector3, side: 1 | -1, body: DanceBody, shape: BodyShape, from = SHOULDER, other?: THREE.Vector3, pair?: { to: THREE.Vector3; w: number }) {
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
  // 両手をひと組として置く所（手拍子・手を合わせる）へ寄せる
  if (pair) P.lerp(pair.to, pair.w);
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

/** 両手をひと組として動かしはじめる・動かしきる、両手の間（腕の長さ = 1） */
const PAIR = [1.2, 0.6] as const;
/** 手のひらを合わせたときの、手首と手首の間（そでの太さの何倍か） */
const PALMS = 0.9;
/** 手を打つとき、右手が動く割合（左手は残りを動く）。右手で、左手を打ちに行く */
const RIGHT_MOVES = 0.6;
/** 手のひらを向かい合わせるために、手首を曲げる角度の上限（ラジアン） */
const WRIST = 1;
const way = new THREE.Vector3();
const spin = new THREE.Quaternion();
const want = new THREE.Matrix4();
const across = new THREE.Vector3();
const thumb = new THREE.Vector3();

/**
 * 両手が近いとき（手拍子・手を合わせる）の、両方の手首の行き先（両肩の真ん中から。メートル）。
 * 手を 1 つずつ体つきに移すと、読み取りのふるえで手と手がずれたり重なったりするので、両手の真ん中と「両手の間」（handsX・Y・Z）から置き直す
 */
function pairHands(left: THREE.Vector3, right: THREE.Vector3, d: DancePose, shape: BodyShape): { w: number; left: THREE.Vector3; right: THREE.Vector3; way: THREE.Vector3 } | undefined {
  if (d.handsX === undefined || d.handsY === undefined || d.handsZ === undefined) return undefined;
  way.set(d.handsX, d.handsY, d.handsZ);
  const gap = way.length();
  const w = 1 - THREE.MathUtils.smoothstep(gap, PAIR[1], PAIR[0]);
  if (w <= 0) return undefined;
  if (gap > 1e-4) way.divideScalar(gap);
  else way.set(1, 0, 0);
  const long = shape.upper + shape.fore;
  const apart = shape.arm * PALMS + Math.max(0, gap - HANDS_TOUCH) * long;
  const middle = left.clone().add(right).multiplyScalar(0.5);
  // 両手の真ん中が、体や頭の中に入らないようにする（手のひら 1 つぶん手前まで）
  pushOut(shape, middle, shape.arm * (1 + PALMS / 2), 1);
  return { w, way: way.clone(), left: middle.clone().addScaledVector(way, apart * (1 - RIGHT_MOVES)), right: middle.clone().addScaledVector(way, -apart * RIGHT_MOVES) };
}

type ArmBones = Partial<Record<"left" | "right", { upper: THREE.Quaternion; lower: THREE.Quaternion; hand: THREE.Quaternion }>>;

/** 腕と手の骨の向き。向きの読めない腕は入れない。wrist は、手首の向きに使う少し前の形（なければ、手はまっすぐ） */
function armBones(d: DancePose, body: DanceBody, wrist?: DancePose, shoulder = SHOULDER): ArmBones {
  const out: ArmBones = {};
  const read = (name: "left" | "right") => {
    upper.set(d[`${name}ArmX`], d[`${name}ArmY`], d[`${name}ArmZ`]);
    fore.set(d[`${name}ForeX`], d[`${name}ForeY`], d[`${name}ForeZ`]);
    // 覚えたファイルが壊れていても、向きのない腕にしない
    return upper.lengthSq() >= 0.01 && fore.lengthSq() >= 0.01;
  };
  const sides = [["left", 1], ["right", -1]] as const;
  // 体つきに移した、左右の手首の場所（腕の向きが読めたものだけ）
  const { shape } = body;
  const place = sides.map(([name, side]) => (shape && read(name) ? wristOnBody(new THREE.Vector3(), upper.normalize(), fore.normalize(), side, body, shape, shoulder) : undefined));
  const pair = shape && place[0] && place[1] ? pairHands(place[0], place[1], d, shape) : undefined;
  const arms = sides.flatMap(([name, side], i) => {
    if (!read(name)) return [];
    // 両手の間を覚えていない踊りは、反対の手と重ならないようにだけする
    if (shape) fitArmToBody(upper, fore, side, body, shape, shoulder, pair ? undefined : place[1 - i], pair && { to: pair[name], w: pair.w });
    else fitArm(upper, fore, side, body);
    rest.set(side, 0, 0);
    to.setFromUnitVectors(rest, upper);
    const local = fore.clone().applyQuaternion(to.clone().invert());
    const chain = to.clone();
    to.setFromUnitVectors(rest, local);
    out[name] = { upper: chain.clone(), lower: to.clone(), hand: new THREE.Quaternion() };
    return [{ name, side, fore: fore.clone(), chain: chain.multiply(to) }];
  });
  for (const arm of arms) {
    to.identity();
    if (wrist) {
      // 前腕の少し前の向きのほうへ、手を残す
      const before = new THREE.Vector3(wrist[`${arm.name}ForeX`], wrist[`${arm.name}ForeY`], wrist[`${arm.name}ForeZ`]).normalize();
      to.setFromUnitVectors(arm.fore, before).slerp(back.identity(), 0.3);
      to.premultiply(from.copy(arm.chain).invert()).multiply(arm.chain);
    }
    if (pair && arms.length === 2) {
      // 手のひらを向かい合わせる。指は、両方の前腕の向きの真ん中（両手の間の向きに直角な成分）
      across.copy(arms[0]!.fore).add(arms[1]!.fore);
      across.addScaledVector(pair.way, -across.dot(pair.way));
      if (across.lengthSq() < 0.04) across.set(0, 0.7, 0.7).addScaledVector(pair.way, -(0.7 * pair.way.y + 0.7 * pair.way.z));
      across.normalize();
      thumb.crossVectors(across, pair.way);
      // 左手は、指（+x）を across へ、手の甲（+y）を左（pair.way）へ。右手は、その裏返し
      want.makeBasis(across.clone().multiplyScalar(arm.side), pair.way.clone().multiplyScalar(arm.side), thumb);
      from.setFromRotationMatrix(want).premultiply(back.copy(arm.chain).invert());
      // 腕の軸まわりのひねり（前腕でできる）と、手首の曲げに分けて、曲げだけを上限で止める
      back.set(from.x, 0, 0, from.w).normalize();
      from.multiply(spin.copy(back).invert());
      const angle = 2 * Math.acos(Math.min(1, Math.abs(from.w)));
      if (angle > WRIST) from.copy(spin.identity().slerp(from, WRIST / angle));
      to.slerp(from.multiply(back), pair.w);
    }
    out[arm.name]!.hand.copy(to);
  }
  return out;
}

/** 四元数を 6 つ並べたときの、それぞれの始まり */
const SIX_QUATS = [0, 4, 8, 12, 16, 20];

/** 両手が合わさっている度合い（0〜1）。両手の間を覚えていない踊りは 0 */
const touching = (d: DancePose) => (d.handsX === undefined ? 0 : 1 - THREE.MathUtils.smoothstep(Math.hypot(d.handsX, d.handsY ?? 0, d.handsZ ?? 0), HANDS_TOUCH, PAIR[1]));

/** 腕と手を、踊りの at 拍めの形へ k だけ動かす。踊りから切り出した乗り方（loose）は、前もってなめらかにしてあるので、そのまま使う */
function poseArms(pose: Pose, dance: Dance, at: number, d: DancePose, k: number, body: DanceBody, loose: ReturnType<typeof looseArms> | null) {
  let arms = armBones(loose?.d ?? d, body, loose?.wrist, dance.shoulder);
  if (!loose && arms.left && arms.right) {
    const { shape } = body;
    const key = [body.shoulder, body.arm, shape?.upper, shape?.fore, shape?.arm].join();
    const flat = ({ left, right }: ArmBones) => [left, right].flatMap((a) => (a ? [a.upper, a.lower, a.hand] : [back.identity(), back, back]).flatMap((q) => q.toArray()));
    const row = ease("arm", dance, at, key, SIX_QUATS, (t) => flat(armBones(danceAt(dance, t), body, undefined, dance.shoulder)), THREE.MathUtils.lerp(EASE, EASE_CLAP, touching(d)));
    const bone = (i: number) => new THREE.Quaternion().fromArray(row, i * 4);
    arms = { left: { upper: bone(0), lower: bone(1), hand: bone(2) }, right: { upper: bone(3), lower: bone(4), hand: bone(5) } };
  }
  for (const name of ["left", "right"] as const) {
    const arm = arms[name];
    if (!arm) continue;
    turnBone(pose, `${name}UpperArm`, arm.upper, k);
    turnBone(pose, `${name}LowerArm`, arm.lower, k);
    turnBone(pose, `${name}Hand`, arm.hand, k);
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

/** 足の置き場と腰の高さ（脚の長さ = 1）。左右の足の [横, 前後, 高さ, かかとを上げたぶんの高さ, 前へ出すぶん（メートル）, 足首の角度] と、[横, 前後, 跳ぶ高さ, 腰を下げる量, 両足のかかとで上がる高さ, 腰の向き] */
function footSpots(d: DancePose, rig: Rig, at: number): number[] {
  const leg = rig.thigh + rig.shin;
  const x = soft(d.x * AMP.shift, MAX.shift);
  const z = soft(d.z * AMP.shift, MAX.shift);
  const feet = (["left", "right"] as const).map((side) => ({
    x: soft(d[`${side}FootX`] * AMP.foot, MAX.foot) - x,
    z: soft(d[`${side}FootZ`] * AMP.foot, MAX.foot) - z,
    up: soft(Math.max(0, d[`${side}FootY`]) * AMP.lift, MAX.lift),
  }));
  // 両足が浮いていれば、跳んでいる
  const rise = Math.min(feet[0]!.up, feet[1]!.up);
  let down = Math.max(0, soft(d.down * AMP.down, MAX.down) + rise);
  for (const f of feet) {
    f.up -= rise;
    // 腰が高すぎて足が届かないとき・ひざが伸びきるときは、届くまで下げる
    down = Math.max(down, 1 - Math.sqrt(Math.max(0, SOFT_KNEE ** 2 - f.x * f.x - f.z * f.z)) - f.up);
  }
  const sole = soleOf(rig);
  // かかと：床についている足は、少し浮かせて、拍に合わせて上下させる（つま先の先は、床の同じ所に残す）
  const heels = feet.map((f) => {
    const angle = (TIPTOE + heelBob(at)) * (1 - THREE.MathUtils.smoothstep(f.up, 0.02, 0.08));
    return { angle, up: (sole.toe * Math.sin(angle) - sole.ankle * (1 - Math.cos(angle))) / leg, front: sole.toe * (1 - Math.cos(angle)) + sole.ankle * Math.sin(angle) };
  });
  // 両足ともかかとを上げたぶんは、体ごと上がる
  const tip = Math.min(heels[0]!.up, heels[1]!.up);
  return [
    ...feet.flatMap((f, i) => [f.x, f.z, f.up, heels[i]!.up, heels[i]!.front, Math.max(heels[i]!.angle, Math.min(TOE, Math.asin(Math.min(1, (f.up * leg * 0.8) / sole.toe))))]),
    x, z, rise, down, tip, soft(d.yaw * AMP.turn, MAX.yaw),
  ];
}

const rigKey = (rig: Rig, body: DanceBody) => {
  const sole = soleOf(rig);
  return [rig.thigh, rig.shin, rig.thighFront, rig.shinBack, body.half, sole.toe, sole.ankle].join();
};

/** 足と腰。体の動く量（メートル）を返す */
function poseLegs(pose: Pose, rig: Rig, dance: Dance, k: number, body: DanceBody, at: number): GrooveResult {
  const leg = rig.thigh + rig.shin;
  const row = ease("leg", dance, at, rigKey(rig, body), [], (t) => footSpots(danceAt(dance, t), rig, t)).map((v) => v * k);
  const [x, z, rise, down, tip, yaw] = row.slice(12) as [number, number, number, number, number, number];
  (["left", "right"] as const).forEach((side, i) => {
    const [fx, fz, lift, heel, front, pitch] = row.slice(i * 6, i * 6 + 6) as [number, number, number, number, number, number];
    const tilt = Math.asin(THREE.MathUtils.clamp(fx, -0.7, 0.7));
    addRotation(pose, `${side}UpperLeg`, 0, 0, tilt);
    addRotation(pose, `${side}Foot`, 0, 0, -tilt);
    // 横へ傾けた脚は、その分だけ長く使う
    const up = 1 - (1 - lift - (heel - tip) - down) / Math.cos(tilt);
    moveFoot(pose, rig, side, fz * leg + front, up * leg, pitch, 0.02);
  });
  addRotation(pose, "hips", 0, yaw, 0);
  // 腰が回っても、足は置いた場所に残す
  const more = plantFeet(pose, rig, body.half, body.front, 0, yaw);
  return { drop: down * leg + more, rise: (rise + tip) * leg, shift: x * leg, slide: z * leg };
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
const SIDE = new THREE.Vector3(1, 0, 0);

/** 踊っているあいだ、いつもかかとを浮かせておく角度（ラジアン）。踊る人は、たいていつま先で立っている */
const TIPTOE = 0.1;
/** かかとを上げる角度の上限（ラジアン） */
const HEEL = 0.8;
/** 足のいちばん下が、床からこの高さ（脚の長さとの比）までなら床についている。ここからは離れている */
const ON_FLOOR = [0.012, 0.045] as const;
/** つま先を、腰の向きから回せる角度の上限（ラジアン）。足首は、これより大きくはひねれない */
const TOE_TURN = 0.7;
/** ひざを曲げ足すとき、ひざを出す向き（体の外へ・前へ） */
const KNEE_WAY = { out: 0.25, front: 1 };

interface Foot {
  side: "left" | "right";
  sign: 1 | -1;
  /** もも・すねの向き（腰の向きを変えたあと、傾ける前の腰から見て） */
  thigh: THREE.Vector3;
  shin: THREE.Vector3;
  /** 腰の真ん中から足首までの深さ（メートル） */
  deep: number;
  /** かかとを上げる角度と、そのぶん足首が床から上がる高さ（メートル） */
  heel: number;
  up: number;
  /** 床についている度合い（0〜1） */
  on: number;
  /** つま先の向き（腰から見て。ラジアン。プラスで体の左へ） */
  turn: number;
  /** つま先の先の場所（腰の真ん中から。キャラクターの左・前。メートル） */
  x: number;
  z: number;
}
interface Legs {
  feet: [Foot, Foot];
  /** 腰の向き・左右の傾き（ラジアン） */
  yaw: number;
  tilt: number;
  /** 腰の真ん中から、床までの深さ（メートル。跳んでいないとき） */
  low: number;
  /** 跳んでいる高さ（メートル） */
  rise: number;
}
const knee = new THREE.Vector3();
const reach = new THREE.Vector3();
const pole = new THREE.Vector3();

/**
 * 足首を、いまの場所から左へ dx・前へ dz（メートル）動かし、脚のつけ根からの深さを deep（省くといまのまま）にして、脚を解き直す。
 * ひざは、いま出ている向きか、前と少し外へ出す
 */
function moveAnkle(foot: Pick<Foot, "thigh" | "shin" | "sign">, rig: Rig, dx: number, dz: number, deep?: number) {
  reach.copy(foot.thigh).multiplyScalar(rig.thigh).addScaledVector(foot.shin, rig.shin);
  knee.copy(foot.thigh).multiplyScalar(rig.thigh);
  reach.x += dx;
  reach.z += dz;
  if (deep !== undefined) reach.y = -Math.max(deep, (rig.thigh + rig.shin) * 0.45);
  // 届かないほど遠くへは、動かさない
  const far = Math.min(reach.length(), (rig.thigh + rig.shin) * SOFT_KNEE);
  reach.setLength(far);
  const along = (rig.thigh * rig.thigh - rig.shin * rig.shin + far * far) / (2 * far);
  const out = Math.sqrt(Math.max(0, rig.thigh * rig.thigh - along * along));
  reach.divideScalar(far);
  pole.set(foot.sign * KNEE_WAY.out, 0, KNEE_WAY.front).multiplyScalar(0.3 * rig.thigh).add(knee);
  pole.addScaledVector(reach, -pole.dot(reach)).normalize();
  knee.copy(reach).multiplyScalar(along).addScaledVector(pole, out);
  foot.thigh.copy(knee).normalize();
  foot.shin.copy(reach).multiplyScalar(far).sub(knee).normalize();
}

/**
 * もも・すねの向きを覚えた踊りの、脚の形（骨を回す前の計算）。at は、踊りの拍（かかとを覚えていない踊りで、かかとを拍に合わせて上げるのに使う）。
 * 見ている人から見た脚の向きは、覚えた向きのまま。ひざの曲がりは、腰の沈みを覚えているぶんだけ足す（正面からの動画では、ひざが前へ曲がるのは見えにくい）
 */
function legsOf(d: DancePose, rig: Rig, body: DanceBody, at: number, fix?: readonly number[]): Legs {
  const leg = rig.thigh + rig.shin;
  const sole = soleOf(rig);
  const applied = soft(d.yaw * AMP.turn, TURN);
  // 腰の向きを控えめにしたぶんは、脚を回して、見ている人から見た脚の向きを変えない
  const yaw = d.yaw - applied;
  // 腰の左右の傾き：上げた脚の側の腰が上がる
  const tilt = soft(d.hipTilt ?? 0, TILT);
  const stand = rig.thigh * Math.cos(rig.thighFront ?? 0) + rig.shin * Math.cos(rig.shinBack ?? 0);
  const feet = ([["left", 1], ["right", -1]] as const).map(([side, sign]): Foot => {
    const t = new THREE.Vector3(d[`${side}ThighX`] ?? 0, d[`${side}ThighY`] ?? -1, d[`${side}ThighZ`] ?? 0);
    const s = new THREE.Vector3(d[`${side}ShinX`] ?? 0, d[`${side}ShinY`] ?? -1, d[`${side}ShinZ`] ?? 0);
    // 覚えたファイルが壊れていても、向きのない脚にしない
    if (t.lengthSq() < 0.01) t.copy(DOWN);
    if (s.lengthSq() < 0.01) s.copy(DOWN);
    t.normalize().applyAxisAngle(UP, yaw);
    s.normalize().applyAxisAngle(UP, yaw);
    const heel = Math.min(HEEL, Math.max(0, d[`${side}Heel`] ?? heelBob(at)) + TIPTOE);
    // つま先の向き：覚えていれば、見ている人から見た向きのまま（腰が回っても、足先はついて回らない）
    const toe = d[`${side}Toe`];
    const turn = toe === undefined ? 0 : THREE.MathUtils.clamp(toe - applied, -TOE_TURN, TOE_TURN);
    return { side, sign, thigh: t, shin: s, deep: 0, heel, up: sole.toe * Math.sin(heel) - sole.ankle * (1 - Math.cos(heel)), on: 0, turn, x: 0, z: 0 };
  });
  const measure = () => {
    for (const f of feet) f.deep = -(rig.thigh * f.thigh.y + rig.shin * f.shin.y) - f.sign * body.half * Math.sin(tilt);
    return Math.max(feet[0]!.deep + feet[0]!.up, feet[1]!.deep + feet[1]!.up);
  };
  const touch = (low: number) => {
    for (const f of feet) f.on = 1 - THREE.MathUtils.smoothstep((low - f.deep - f.up) / leg, ON_FLOOR[0], ON_FLOOR[1]);
  };
  let low = measure();
  // 足の高さは、覚えた高さに合わせる。脚の向きとかかとの角度から出した高さは、左右で少しずれて、止まっている足のほうが浮くことがある
  // （そうなると、腰が、動かしている足について行って、止まっている足がすべる）。
  // 足のいちばん下の高さ：覚えた足首の高さから、かかとを上げて下がるぶんを引く。0 より下なら、床についている。
  // 脚は伸ばせないので、低すぎる側の脚を縮めて（ひざを少し曲げて）合わせる
  const rest = sole.toe * Math.sin(TIPTOE) - sole.ankle * (1 - Math.cos(TIPTOE));
  const above = feet.map((f) => Math.max(0, Math.max(0, d[`${f.side}FootY`]) * leg - (f.up - rest)));
  const least = Math.min(above[0]!, above[1]!);
  const floors = feet.map((f, k) => f.deep + f.up + above[k]! - least);
  const hip = Math.min(floors[0]!, floors[1]!);
  feet.forEach((f, k) => {
    if (floors[k]! - hip > 1e-6) moveAnkle(f, rig, 0, 0, -(rig.thigh * f.thigh.y + rig.shin * f.shin.y) - (floors[k]! - hip));
  });
  low = measure();
  touch(low);
  // 腰の沈み：覚えた腰の高さまで、ひざを曲げる。上げている足も同じだけ縮めて、床からの高さを変えない
  const lift = Math.max(0, Math.min(d.leftFootY, d.rightFootY));
  const want = stand - soft(Math.max(0, d.down + lift) * AMP.down, MAX.down) * leg;
  // 床についている足の足首から、腰までの高さで比べる（両足がついていれば、その平均。支える足が入れかわるときに飛ばない）
  const over = (feet[0]!.on * (feet[0]!.deep - want) + feet[1]!.on * (feet[1]!.deep - want)) / (feet[0]!.on + feet[1]!.on);
  if (over > 0) {
    for (const f of feet) moveAnkle(f, rig, 0, 0, -(rig.thigh * f.thigh.y + rig.shin * f.shin.y) - over);
    low = measure();
    touch(low);
  }
  const [c, sn] = [Math.cos(applied), Math.sin(applied)];
  // 床についた足を、ついた場所に残すぶん（キャラクターの左・前。メートル）だけ、足首を動かす
  // 床の上を動いてしまう足（踏みかえる足）は、そのあいだ少し持ち上げる
  if (fix) {
    feet.forEach((f, i) => moveAnkle(f, rig, fix[i * 3]! * c - fix[i * 3 + 1]! * sn, fix[i * 3]! * sn + fix[i * 3 + 1]! * c, -(rig.thigh * f.thigh.y + rig.shin * f.shin.y) - fix[i * 3 + 2]!));
    low = measure();
    touch(low);
  }
  for (const f of feet) {
    // 腰の向きから見た、つま先の先の場所
    const long = sole.toe * Math.cos(f.heel) - sole.ankle * Math.sin(f.heel);
    const hx = f.sign * body.half * Math.cos(tilt) + rig.thigh * f.thigh.x + rig.shin * f.shin.x + long * Math.sin(f.turn);
    const hz = rig.thigh * f.thigh.z + rig.shin * f.shin.z + long * Math.cos(f.turn);
    f.x = hx * c + hz * sn;
    f.z = -hx * sn + hz * c;
  }
  return { feet: feet as [Foot, Foot], yaw: applied, tilt, low, rise: soft(lift * AMP.leap, MAX.lift) * leg };
}

/** 踊りごとの、腰の通り道と、足を床の場所に残すための足首のずらし（区切りごと。メートル）。体つきが変わったら作り直す */
interface Path {
  key: string;
  x: Float32Array;
  z: Float32Array;
  /** 区切りごとに、左の足を左・前・上へずらす長さ、右の足の同じもの */
  fix: Float32Array;
}
const paths = new WeakMap<Dance, Path>();
/** 腰を動かす幅の上限（脚の長さとの比）。これを超える踊りは、通り道を縮める（足は少しすべる） */
const ROAM = 0.6;
/** 元の踊りで、足がこれより速く動いていたら（脚の長さとの比。1 区切りあたり）、その足は床の上で止まっていない */
const STILL = 0.02;
/** 足首をずらす長さの上限（脚の長さとの比）。これより大きくずれるときは、足を動かす（踏みかえ） */
const FIX = 0.12;
/** 踏みかえる足を持ち上げる高さの上限（脚の長さとの比） */
const STEP_UP = 0.06;

/**
 * 床についている足がすべらないように、腰の通り道を決める：ついている足の、腰から見た場所が動いたぶんだけ、腰を逆へ動かす。
 * 両足がついているときは、元の踊りで動いていなかったほうの足に合わせる。跳んでいるあいだは、腰は動かさない。
 * 合わせなかったほうの足は、ついた場所に残るように、足首をずらして脚を解き直す（fix）
 */
function rootPath(dance: Dance, rig: Rig, body: DanceBody): Path {
  const key = rigKey(rig, body);
  const kept = paths.get(dance);
  if (kept?.key === key) return kept;
  const n = dance.frames.length;
  const leg = rig.thigh + rig.shin;
  const x = new Float32Array(n);
  const z = new Float32Array(n);
  const fix = new Float32Array(n * 6);
  const poses = Array.from({ length: n }, (_, i) => danceAt(dance, i / PER_BEAT));
  const shapes = poses.map((d, i) => {
    const before = poses[(i + n - 1) % n]!;
    const legs = legsOf(d, rig, body, i / PER_BEAT);
    const air = 1 - THREE.MathUtils.smoothstep(legs.rise / leg, 0.004, 0.02);
    return legs.feet.map((f) => {
      const moved = Math.hypot(d[`${f.side}FootX`] - before[`${f.side}FootX`], d[`${f.side}FootZ`] - before[`${f.side}FootZ`]);
      return { x: f.x, z: f.z, on: f.on * air, w: f.on * air * (Math.exp(-((moved / STILL) ** 2)) + 0.02) };
    });
  });
  const step = (a: (typeof shapes)[number], b: (typeof shapes)[number]) => {
    let [sum, dx, dz] = [0, 0, 0];
    b.forEach((f, k) => {
      const w = Math.min(f.w, a[k]!.w);
      sum += w;
      dx += w * (f.x - a[k]!.x);
      dz += w * (f.z - a[k]!.z);
    });
    return sum > 1e-5 ? [-dx / sum, -dz / sum] : [0, 0];
  };
  for (let i = 1; i < n; i++) {
    const [dx, dz] = step(shapes[i - 1]!, shapes[i]!);
    x[i] = x[i - 1]! + dx!;
    z[i] = z[i - 1]! + dz!;
  }
  // くり返したときに飛ばないよう、終わりとはじめのずれを全体にならし、真ん中を原点にする
  const [ex, ez] = step(shapes[n - 1]!, shapes[0]!);
  const drift = [x[n - 1]! + ex!, z[n - 1]! + ez!];
  for (const [path, off] of [[x, drift[0]!], [z, drift[1]!]] as const) {
    for (let i = 0; i < n; i++) path[i]! -= (off * i) / n;
    const sorted = [...path].sort((a, b) => a - b);
    const middle = (sorted[0]! + sorted[n - 1]!) / 2;
    const most = Math.max(1e-6, (sorted[n - 1]! - sorted[0]!) / 2);
    const fit = Math.min(1, (ROAM * leg) / most);
    for (let i = 0; i < n; i++) path[i] = (path[i]! - middle) * fit;
  }
  // 足を、ついた場所に残す：ついたときの場所を覚えておき、そこからずれたぶんだけ足首を戻す。2 回りして、はじめの区切りにも前の回りの続きを入れる
  for (const k of [0, 1]) {
    let lock: [number, number] | null = null;
    let last: [number, number] = [0, 0];
    for (let turn = 0; turn < 2 * n; turn++) {
      const i = turn % n;
      const f = shapes[i]![k]!;
      const here: [number, number] = [x[i]! + f.x, z[i]! + f.z];
      if (f.on > 0.5) {
        lock ??= [here[0] + last[0], here[1] + last[1]];
        let dx: number = lock[0] - here[0];
        let dz: number = lock[1] - here[1];
        const far = Math.hypot(dx, dz);
        // 大きくずれるときは、覚えた場所のほうを寄せる（足が床の上を動く）。動くあいだは、足を持ち上げる
        let dragged = 0;
        if (far > FIX * leg) {
          dragged = far - FIX * leg;
          [dx, dz] = [(dx * FIX * leg) / far, (dz * FIX * leg) / far];
          lock = [here[0] + dx, here[1] + dz];
        }
        last = [dx, dz];
        if (turn >= n) fix[i * 6 + k * 3 + 2] = Math.min(STEP_UP * leg, dragged * 1.5);
      } else {
        // 離れた足は、ずらしたぶんを数区切りで戻す
        lock = null;
        last = [last[0] * 0.5 * f.on * 2, last[1] * 0.5 * f.on * 2];
      }
      fix[i * 6 + k * 3] = last[0];
      fix[i * 6 + k * 3 + 1] = last[1];
    }
    // 持ち上げはじめと下ろし終わりを、なだらかにする
    const up = Array.from({ length: n }, (_, i) => fix[i * 6 + k * 3 + 2]!);
    for (let i = 0; i < n; i++) fix[i * 6 + k * 3 + 2] = Math.max(up[i]!, 0.5 * up[(i + 1) % n]!, 0.5 * up[(i + n - 1) % n]!);
  }
  const made = { key, x, z, fix };
  paths.set(dance, made);
  return made;
}

/** 腰の通り道の、at 拍めの場所と、足首のずらし（メートル） */
function rootAt(dance: Dance, at: number, rig: Rig, body: DanceBody): { x: number; z: number; fix: number[] } {
  const { x, z, fix } = rootPath(dance, rig, body);
  const n = x.length;
  const s = (((at * PER_BEAT) % n) + n) % n;
  const i = Math.floor(s) % n;
  const u = s - Math.floor(s);
  const j = (i + 1) % n;
  const mix = (a: number, b: number) => a + (b - a) * u;
  return { x: mix(x[i]!, x[j]!), z: mix(z[i]!, z[j]!), fix: [0, 1, 2, 3, 4, 5].map((k) => mix(fix[i * 6 + k]!, fix[j * 6 + k]!)) };
}

/**
 * もも・すねの向きを覚えた踊りの、脚と腰。脚の向きを、覚えた向きのまま骨に移す（足の場所から解かないので、横へのけり上げも、ひざを曲げて上げた形も出る）。
 * 腰の高さは、低いほうの足が床につくように決め、腰の場所は、ついている足がすべらないように決める。
 * 足首：床の近くでは足の裏を床と平行にしてから、かかとを上げる（つま先の先で立つ）。上げた足は、半分だけすねについて行く
 */
function legBones(rig: Rig, body: DanceBody, dance: Dance, at: number): number[] {
  const d = danceAt(dance, at);
  const out: number[] = [];
  const leg = rig.thigh + rig.shin;
  const front = rig.thighFront ?? 0;
  const back = rig.shinBack ?? 0;
  const root = rootAt(dance, at, rig, body);
  const legs = legsOf(d, rig, body, at, root.fix);
  const { tilt } = legs;
  /** 立っているときの、脚のつけ根から足首までの深さ */
  const stand = rig.thigh * Math.cos(front) + rig.shin * Math.cos(back);
  for (const f of legs.feet) {
    // 脚と胴の向きは、腰を傾けたぶんを戻して、見え方を変えない
    thigh.copy(f.thigh).applyAxisAngle(FRONT, -tilt);
    shin.copy(f.shin).applyAxisAngle(FRONT, -tilt);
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
    out.push(...swing.toArray(), ...twist.toArray());
    // 足の裏：床と平行に（腰を傾けたぶんも戻す）してから、かかとを上げる。上げた足は、半分だけすねについて行く
    whole.copy(swing).multiply(twist).invert().multiply(level.setFromAxisAngle(FRONT, -tilt)).multiply(level.setFromAxisAngle(UP, f.turn));
    const lifted = THREE.MathUtils.smoothstep((legs.low - f.deep - f.up) / leg, 0.03, 0.2);
    whole.slerp(twist.identity(), lifted * 0.5).multiply(level.setFromAxisAngle(SIDE, f.heel));
    out.push(...whole.toArray());
  }
  // 立っているときより腰が下がるぶんと、上がるぶん（かかとを上げた・腰が傾いて立っている側の腰が下がった・跳んだ）
  return [...out, legs.yaw, tilt, stand - legs.low, legs.rise, root.x, root.z];
}

/** もも・すねの向きを覚えた踊りの、脚と腰を、ポーズに足す */
function poseLegsByBones(pose: Pose, rig: Rig, k: number, body: DanceBody, dance: Dance, at: number): GrooveResult {
  const row = ease("leg", dance, at, rigKey(rig, body), SIX_QUATS, (t) => legBones(rig, body, dance, t));
  (["leftUpperLeg", "leftLowerLeg", "leftFoot", "rightUpperLeg", "rightLowerLeg", "rightFoot"] as const).forEach((bone, i) => turnBone(pose, bone, to.fromArray(row, i * 4), k));
  const [yaw, tilt, drop, rise, shift, slide] = row.slice(24).map((v) => v * k) as [number, number, number, number, number, number];
  addRotation(pose, "hips", 0, yaw, tilt);
  addRotation(pose, "spine", 0, 0, -tilt / 2);
  addRotation(pose, "chest", 0, 0, -tilt / 2);
  return { drop: Math.max(0, drop), rise: rise + Math.max(0, -drop), shift, slide };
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
  // 上半身だけで踊る（骨ごとの動きのない踊り）：脚と腰は動かさず、立ったまま、腕・上半身・頭だけを踊りの形にする
  const upperOnly = !!now.upper && !now.dance.take;
  const bones = hasLegs(d) && !now.stay && !upperOnly;
  if (legs && !now.stay && !upperOnly) Object.assign(out, bones ? poseLegsByBones(pose, rig, k, body, now.dance, now.at) : poseLegs(pose, rig, now.dance, k, body, now.at));
  const small = legs ? 1 : 0.6;
  const yaw = legs && !upperOnly ? soft(d.yaw * AMP.turn, bones ? TURN : MAX.yaw) : 0;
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
    poseArms(pose, now.dance, now.at, d, k, body, loose);
    poseFingers(pose, now.dance.hands, k);
  }
  return out;
}

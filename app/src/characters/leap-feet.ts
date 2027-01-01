import * as THREE from "three";
import type { Leap } from "../character";
import { soleOf, type Rig } from "./motion";

const UP = new THREE.Vector3(0, 1, 0);
const X = new THREE.Vector3(1, 0, 0);
const STEP_HEIGHT = 0.12;
const CLICK_STEP_HEIGHT = 0.045;
const AIR_BLEND = 0.15;
const EPSILON = 0.00001;
/** ひざがまっすぐに近いとき、ももの前へ向けて曲げるための、小さな出っぱり（メートル。nudge） */
const NUDGE_FRONT = 0.004;
/** 歩きを切り返して足を踏みかえる間、ひざを伸ばし切らないために残す脚長の割合 */
const TURN_KNEE_ROOM = 0.015;
/** 元のポーズのひざの曲がり（メートル）：ここからここまでのあいだで、体の前へ曲げるのをやめて、元のポーズの向きに任せる */
const BEND_CLEAR = [0.02, 0.1] as const;
/** まっすぐに近い脚のひざを、体の前へ寄せる強さ（メートル） */
const BEND_FORWARD = 0.08;

/** しゃがんだ脚の長さ（腰から足首まで。伸ばした長さに対する割合）：この上のあいだで、ひざの向きを体の前へ替える */
const FOLDED = [0.25, 0.5] as const;

/** 足を踏みかえる途中（0〜1）の、足の上がり方（0〜1）。床をはなれるときと着くときに、ひざがかくんと動かないよう、ゆっくりにする */
function liftOf(step: number): number {
  return Math.sin(Math.PI * step) ** 2;
}

/** 片脚：ももとすねの長さから、足首が target に届く形を解く（ジャンプ・方向転換・歩く足の運びで使う） */
export class Leg {
  readonly rest: THREE.Vector3;
  readonly thigh: number;
  readonly shin: number;
  readonly target = new THREE.Vector3();
  readonly facing = new THREE.Quaternion();

  constructor(
    readonly upper: THREE.Object3D,
    readonly lower: THREE.Object3D,
    readonly foot: THREE.Object3D,
    readonly index: number,
    body: THREE.Object3D,
  ) {
    this.rest = body.worldToLocal(foot.getWorldPosition(new THREE.Vector3()));
    const knee = lower.getWorldPosition(new THREE.Vector3());
    this.thigh = knee.distanceTo(upper.getWorldPosition(new THREE.Vector3()));
    this.shin = knee.distanceTo(foot.getWorldPosition(new THREE.Vector3()));
  }

  // ひざは元のポーズが曲がる向きに残し、ももとすねの長さから足首に届く場所を求める。
  solve(target: THREE.Vector3, facing: THREE.Quaternion, forward: THREE.Vector3, weight: number) {
    const hip = this.upper.getWorldPosition(new THREE.Vector3());
    const knee = this.lower.getWorldPosition(new THREE.Vector3());
    const axis = target.clone().sub(hip);
    const distance = THREE.MathUtils.clamp(axis.length(), Math.abs(this.thigh - this.shin) + EPSILON, this.thigh + this.shin - EPSILON);
    axis.normalize();
    const along = (this.thigh ** 2 - this.shin ** 2 + distance ** 2) / (2 * distance);
    // 元のポーズの脚（つけ根から足首）から見たひざの出っぱりを、脚といっしょに target のほうへ回す
    // （target から見て測ると、まっすぐな脚でも、足を振り出しただけでひざが横へ曲がって見える）
    const before = this.foot.getWorldPosition(new THREE.Vector3()).sub(hip).normalize();
    const bend = knee.clone().sub(hip);
    bend.addScaledVector(before, -bend.dot(before)).applyQuaternion(new THREE.Quaternion().setFromUnitVectors(before, axis));
    // ひざがつま先と反対（後ろ）へ向いていたら（歩いている途中の形から解き始めたときなど）、前へ折り返す。ひざは前にしか曲がらない
    const toe = new THREE.Vector3(0, 0, 1).applyQuaternion(facing);
    const front = toe.addScaledVector(axis, -toe.dot(axis));
    if (front.lengthSq() > EPSILON && bend.dot(front) < 0) {
      front.normalize();
      bend.addScaledVector(front, -2 * bend.dot(front));
    }
    // 元のポーズのひざがまっすぐに近いほど、内またのひねりを少し残したまま、体の前へ曲げる
    // （曲がりが小さいうちは、ひざの向きが決まらない。境目で向きが飛ばないよう、なめらかに混ぜる）
    const ahead = BEND_FORWARD * (1 - THREE.MathUtils.smoothstep(bend.length(), BEND_CLEAR[0], BEND_CLEAR[1]));
    bend.addScaledVector(forward, ahead).addScaledVector(axis, -ahead * forward.dot(axis));
    // 深くしゃがんで足が腰に近いときは、元のポーズの向きがあてにならない（ひざが床の下へ回ることがある）ので、体の前の、少し上へ向ける
    const near = 1 - THREE.MathUtils.smoothstep(distance / (this.thigh + this.shin), FOLDED[0], FOLDED[1]);
    if (near > 0) {
      const fold = forward.clone().addScaledVector(UP, 0.6);
      fold.addScaledVector(axis, -fold.dot(axis));
      if (fold.lengthSq() > EPSILON) bend.normalize().lerp(fold.normalize(), near);
    }
    const kneeTarget = hip.clone().addScaledVector(axis, along)
      .addScaledVector(bend.normalize(), Math.sqrt(Math.max(0, this.thigh ** 2 - along ** 2)));
    const upperPose = this.upper.quaternion.clone();
    const lowerPose = this.lower.quaternion.clone();
    const footPose = this.foot.quaternion.clone();
    this.aim(this.upper, this.lower, kneeTarget);
    this.aim(this.lower, this.foot, target);
    this.foot.quaternion.copy(this.foot.parent!.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(facing));
    this.upper.quaternion.slerp(upperPose, 1 - weight);
    this.lower.quaternion.slerp(lowerPose, 1 - weight);
    this.foot.quaternion.slerp(footPose, 1 - weight);
  }

  /**
   * いまの形から、足首だけを target へ少し動かす。ひざの向きは、いまの形のまま（solve のように選び直さない）。
   * ひざがまっすぐに近いときは、ももの前へ曲げる
   */
  nudge(target: THREE.Vector3, facing: THREE.Quaternion) {
    const hip = this.upper.getWorldPosition(new THREE.Vector3());
    const before = this.foot.getWorldPosition(new THREE.Vector3()).sub(hip).normalize();
    const bend = this.lower.getWorldPosition(new THREE.Vector3()).sub(hip);
    const thigh = bend.clone().normalize();
    bend.addScaledVector(before, -bend.dot(before));
    const front = new THREE.Vector3(0, 0, 1).applyQuaternion(this.upper.getWorldQuaternion(new THREE.Quaternion()));
    front.addScaledVector(thigh, -front.dot(thigh)).normalize();
    bend.addScaledVector(front, NUDGE_FRONT);
    const axis = target.clone().sub(hip);
    const distance = THREE.MathUtils.clamp(axis.length(), Math.abs(this.thigh - this.shin) + EPSILON, this.thigh + this.shin - EPSILON);
    axis.normalize();
    bend.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(before, axis));
    bend.addScaledVector(axis, -bend.dot(axis)).normalize();
    const along = (this.thigh ** 2 - this.shin ** 2 + distance ** 2) / (2 * distance);
    this.aim(this.upper, this.lower, hip.clone().addScaledVector(axis, along).addScaledVector(bend, Math.sqrt(Math.max(0, this.thigh ** 2 - along ** 2))));
    this.aim(this.lower, this.foot, target);
    this.foot.quaternion.copy(this.foot.parent!.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(facing));
  }

  private aim(joint: THREE.Object3D, child: THREE.Object3D, target: THREE.Vector3) {
    const from = joint.worldToLocal(child.getWorldPosition(new THREE.Vector3())).normalize();
    const to = joint.worldToLocal(target.clone()).normalize();
    joint.quaternion.multiply(new THREE.Quaternion().setFromUnitVectors(from, to));
  }

  /** 足首をその場に置いたまま、ひざに余裕を残すのに必要な腰の下げ幅。同じ座標系で測る */
  dropToReach(hip: THREE.Vector3, ankle: THREE.Vector3, kneeRoom: number): number {
    const distance = (this.thigh + this.shin) * (1 - kneeRoom) - EPSILON;
    const horizontal = (hip.x - ankle.x) ** 2 + (hip.z - ankle.z) ** 2;
    return Math.max(0, hip.y - ankle.y - Math.sqrt(Math.max(0, distance ** 2 - horizontal)));
  }
}

/** 体の両脚（左・右の順）。脚の骨がそろっていない体では、空の配列 */
export function legsOf(rig: Rig, body: THREE.Object3D): Leg[] {
  const legs: Leg[] = [];
  for (const [index, side] of (["left", "right"] as const).entries()) {
    const upper = rig.bones[`${side}UpperLeg`];
    const lower = rig.bones[`${side}LowerLeg`];
    const foot = rig.bones[`${side}Foot`];
    if (upper && lower && foot && lower.parent && foot.parent) {
      const leg = new Leg(upper, lower, foot, index, body);
      if (leg.thigh > EPSILON && leg.shin > EPSILON) legs.push(leg);
    }
  }
  return legs;
}

/** 足首の位置を決めてから、ジャンプや方向転換の脚のポーズを解く。 */
export class LeapFeet {
  private readonly legs: Leg[];
  private readonly sole: NonNullable<Rig["sole"]>;

  constructor(rig: Rig, body: THREE.Object3D) {
    this.sole = soleOf(rig);
    this.legs = legsOf(rig, body);
  }

  /** from は向きを変える前の体の向き、to は後ろを向ききったときの向き（π か -π）。終わると from へ戻る。take は、歩いてきた足の運びから引き継いだ度合い（0〜1） */
  apply(root: THREE.Object3D, leap: Leap, offsetY: number, pitch: number, from = 0, to = Math.PI, take = 1): number {
    if (leap.phase === "turn" || leap.phase === "turnBack") {
      const progress = leap.phase === "turn" ? leap.k : 1 - leap.k;
      const yaw = THREE.MathUtils.lerp(from, to, THREE.MathUtils.smoothstep(progress, 0, 1));
      return this.applyTurn(root, yaw, offsetY, from, to, progress, take);
    }
    const air = leap.phase === "air";
    // 踏み切りと着地の直前だけ、空中のポーズを床側のポーズへつなぐ。
    const weight = air
      ? 1 - THREE.MathUtils.smoothstep(Math.min(leap.k, 1 - leap.k), 0, AIR_BLEND)
      : 1;
    if (weight === 0 || this.legs.length === 0) return 0;
    if (air) offsetY -= leap.height * 4 * leap.k * (1 - leap.k);
    return this.solve(root, to, offsetY, weight * take, (leg) => this.place(leg, to, 0, pitch));
  }

  /**
   * クリックの方向転換は、行きも戻りも一度に片足だけを置き直す。pitch はつま先立ちで上げたかかとの角度。
   * angle は押す側を向いたときの体の向き（真横。from にいちばん近い値）。
   * from は向きを変える前の体の向き（もう押す側を向いていれば、足は置き直さない）。終わると from へ戻る
   */
  applyClick(root: THREE.Object3D, angle: number, turn: number, offsetY: number, pitch = 0, from = 0, weight = 1): number {
    // 回る側の足から置き直す
    const leading = angle >= from ? 0 : 1;
    const moved = Math.min(1, Math.abs(angle - from) / (Math.PI / 2));
    return this.solve(root, from + (angle - from) * turn, offsetY, weight, (leg) => {
      const step = THREE.MathUtils.clamp(turn * 2 - (leg.index === leading ? 0 : 1), 0, 1);
      this.place(leg, from + (angle - from) * THREE.MathUtils.smoothstep(step, 0, 1), CLICK_STEP_HEIGHT * moved * liftOf(step), pitch);
    });
  }

  /** 立っているときの足首の高さ（メートル） */
  get ankle(): number {
    return this.legs[0]?.rest.y ?? 0;
  }

  /** 足首の、画面の中での位置（左・右の順） */
  feet(): THREE.Vector3[] {
    return this.legs.map((leg) => leg.foot.getWorldPosition(new THREE.Vector3()));
  }

  /** 足首を targets（画面の中での位置。左・右の順。null の足はそのまま）に置く。足の向きは、いまのポーズのまま */
  putFeet(targets: (THREE.Vector3 | null)[], yaw: number, root: THREE.Object3D, weight: number, reversing = false): number {
    const forward = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw)).applyQuaternion(root.getWorldQuaternion(new THREE.Quaternion()));
    let drop = 0;
    if (reversing) {
      this.legs.forEach((leg, i) => {
        const to = targets[i];
        if (to) drop = Math.max(drop, leg.dropToReach(leg.upper.getWorldPosition(new THREE.Vector3()), to, TURN_KNEE_ROOM));
      });
    }
    this.legs.forEach((leg, i) => {
      const to = targets[i];
      if (to) leg.solve(leg.target.copy(to).addScaledVector(UP, drop), leg.foot.getWorldQuaternion(new THREE.Quaternion()), forward, weight);
    });
    return drop * weight;
  }

  private solve(root: THREE.Object3D, yaw: number, offsetY: number, weight: number, place: (leg: Leg) => void, kneeRoom = 0): number {
    const rootFacing = root.getWorldQuaternion(new THREE.Quaternion());
    const forward = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw)).applyQuaternion(rootFacing);
    let drop = 0;
    for (const leg of this.legs) {
      place(leg);
      leg.target.y -= offsetY;
      const hip = root.worldToLocal(leg.upper.getWorldPosition(new THREE.Vector3()));
      drop = Math.max(drop, leg.dropToReach(hip, leg.target, kneeRoom));
    }
    for (const leg of this.legs) {
      // Actor があとで腰を下げる分を、いま解く足首の座標に織り込む。
      leg.target.y += drop;
      leg.solve(root.localToWorld(leg.target), leg.facing.premultiply(rootFacing), forward, weight);
    }
    return drop * weight;
  }

  /** 後ろを向く・向き直るときの足。片脚で体を支えるあいだは、ひざが伸びきらないよう腰を少し下げる */
  applyTurn(root: THREE.Object3D, yaw: number, offsetY: number, from: number, to: number, step?: number, take = 1): number {
    const progress = step ?? (Math.abs(to - from) > 1e-4 ? THREE.MathUtils.clamp((yaw - from) / (to - from), 0, 1) : 1);
    const kneeRoom = 0.02 * Math.min(1, Math.abs(to - from)) * Math.sin(Math.PI * progress) ** 2;
    return this.solve(root, yaw, offsetY, take, leg => this.placeTurn(leg, progress, from, to), kneeRoom);
  }

  // 向き替え（from から to まで）を左右交互の4歩に分け、床にある足の位置と向きを保つ。回る角度が小さければ、足も小さく上げる
  private placeTurn(leg: Leg, progress: number, from: number, to: number) {
    const step = progress * 4 - leg.index;
    const first = THREE.MathUtils.clamp(step, 0, 1);
    const second = THREE.MathUtils.clamp(step - 2, 0, 1);
    const angle = from + (to - from) * (THREE.MathUtils.smoothstep(first, 0, 1) + THREE.MathUtils.smoothstep(second, 0, 1)) / 2;
    // その場での向き替えは、足首が円周に沿って進む短い一歩。歩幅に合わせて床を越える高さを決める
    const stride = Math.hypot(leg.rest.x, leg.rest.z) * Math.abs(to - from) / 2;
    const lift = Math.min(STEP_HEIGHT, stride * 0.35) * (liftOf(first) + liftOf(second));
    this.place(leg, angle, lift, 0);
  }

  private place(leg: Leg, angle: number, lift: number, pitch: number) {
    leg.target.copy(leg.rest);
    // かかとを上げるとき、つま先はその場に置く。
    const { toe, ankle } = this.sole;
    leg.target.y += lift + toe * Math.sin(pitch) - ankle * (1 - Math.cos(pitch));
    leg.target.z += toe * (1 - Math.cos(pitch)) + ankle * Math.sin(pitch);
    leg.target.applyAxisAngle(UP, angle);
    leg.facing.setFromAxisAngle(UP, angle).multiply(new THREE.Quaternion().setFromAxisAngle(X, pitch));
  }
}

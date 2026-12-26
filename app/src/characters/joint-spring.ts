import * as THREE from "three";
import type { BoneName, Rig } from "./motion";

// 胴・頭・腕の関節を、重さのあるばねのようにつなぐ。
// 動きが決めた角度をそのまま当てると、動きの始まり・切りかわり・手を伸ばす計算の折れ目で、関節が一瞬で動いて機械っぽく見える。
// 行きすぎないばね（臨界減衰）で追いかけて、どの関節も、だんだん速く・だんだん遅く動くようにする。
// 腰と脚は入れない（遅らせると、床についている足がすべる）。脚は、足の置き場所のほうをなめらかにする。

/** ばねの速さ（1/秒。2 ÷ これ が、遅れの秒数）。free はふだん、walk は歩くとき（腕の振りが脚に遅れないように）、touch は何かに触れるとき（触れる場所と時刻がずれないように）、hit は頭をぶつけて、一瞬でひるむとき */
export const SPRING = { free: 34, walk: 120, touch: 60, hit: 600 };
/** 速さを切りかえる速さ（1/秒） */
const CHANGE = 12;
/** 追いかけるのをやめるとき、ばねを速くしていく速さ（1/秒）と、決めた形そのままとみなす速さ（1/秒） */
const LET_GO = 14;
const PLAIN = 400;
/** これより長くコマがあいたら（秒）、追いかけずに合わせる */
const GAP = 0.2;

const BONES: readonly BoneName[] = [
  "spine", "chest", "neck", "head",
  "leftShoulder", "rightShoulder", "leftUpperArm", "rightUpperArm", "leftLowerArm", "rightLowerArm", "leftHand", "rightHand",
];

interface Joint {
  bone: THREE.Object3D;
  /** いま見せている向きと、回る速さ（ラジアン/秒。軸 × 速さ） */
  at: THREE.Quaternion;
  speed: THREE.Vector3;
  /** 胴・首・頭・肩（頭をぶつけたとき、すぐにひるむところ。腕は、遅れていた分が一瞬で動かないように、ふつうに追いかける） */
  core: boolean;
}

const step = new THREE.Quaternion();
const off = new THREE.Vector3();
const push = new THREE.Vector3();

/** from から to への回り方（軸 × 角度。近いほうへ回る） */
export function between(from: THREE.Quaternion, to: THREE.Quaternion, out: THREE.Vector3): THREE.Vector3 {
  step.copy(from).invert().premultiply(to);
  const sign = step.w < 0 ? -1 : 1;
  const sin = Math.hypot(step.x, step.y, step.z);
  const scale = sin < 1e-8 ? 2 * sign : (sign * 2 * Math.atan2(sin, Math.abs(step.w))) / sin;
  return out.set(step.x, step.y, step.z).multiplyScalar(scale);
}

/** 軸 × 角度の回り方 */
export function rotation(turn: THREE.Vector3): THREE.Quaternion {
  const angle = turn.length();
  const k = angle < 1e-8 ? 0.5 : Math.sin(angle / 2) / angle;
  return step.set(turn.x * k, turn.y * k, turn.z * k, Math.cos(angle / 2));
}

/** 目標からのずれ off と速さ speed を、行きすぎないばね（臨界減衰。rate は 1/秒）で dt 秒だけ進める */
export function follow(off: THREE.Vector3, speed: THREE.Vector3, rate: number, dt: number) {
  push.copy(speed).addScaledVector(off, rate);
  const fade = Math.exp(-rate * dt);
  off.addScaledVector(push, dt).multiplyScalar(fade);
  speed.addScaledVector(push, -rate * dt).multiplyScalar(fade);
}

/**
 * ばねの速さを、次のコマの速さへ移す。to が null（追いかけるのをやめる）なら、だんだん速くして、最後は Infinity（決めた形そのまま）になる。
 * すぐに合わせると、遅れていた分だけ関節が一瞬で動く
 */
export function ramp(rate: number, to: number | null, dt: number): number {
  if (to !== null) return to;
  const next = rate * Math.exp(LET_GO * dt);
  return next > PLAIN ? Infinity : next;
}

export class JointSprings {
  private readonly joints: Joint[];
  private fresh = true;
  private rate = SPRING.free;

  constructor(rig: Rig) {
    this.joints = BONES.flatMap((name) => {
      const bone = rig.bones[name];
      return bone ? [{ bone, at: new THREE.Quaternion(), speed: new THREE.Vector3(), core: !/Arm|Hand/.test(name) }] : [];
    });
  }

  /** 骨の角度を決めきったあとに呼ぶ。rate はばねの速さ。null なら、だんだん速くして、決めた角度をそのまま見せる（Infinity なら、すぐに。踊り・曲に乗る動きは、自分でなめらかにしている） */
  apply(dt: number, rate: number | null) {
    if (dt <= 0) return;
    const jump = this.fresh || dt > GAP;
    const hit = rate === SPRING.hit;
    if (rate === null) this.rate = jump ? Infinity : ramp(this.rate, null, dt);
    else {
      const want = hit ? SPRING.touch : rate;
      this.rate = jump || this.rate === Infinity ? want : this.rate + (want - this.rate) * Math.min(1, dt * CHANGE);
    }
    const match = jump || this.rate === Infinity;
    for (const { bone, at, speed, core } of this.joints) {
      const to = bone.quaternion;
      if (match) {
        // 追いかけはじめるときに速さがつながるよう、いまの速さは測っておく
        if (jump) speed.set(0, 0, 0);
        else between(at, to, speed).divideScalar(dt);
        at.copy(to);
        continue;
      }
      between(to, at, off);
      follow(off, speed, hit && core ? SPRING.hit : this.rate, dt);
      at.copy(to).premultiply(rotation(off)).normalize();
      to.copy(at);
    }
    this.fresh = false;
  }

  /** 次のコマは、追いかけずに合わせる */
  reset() {
    this.fresh = true;
  }
}

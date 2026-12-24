import type { GaitKind } from "../character";
import { clamp } from "../stage";

// 音楽に乗りながら進む歩き方（指示書 G）の、足の置き場所と体の向き。骨に当てるのは humanoid.ts の poseGait。
// 足は床に置いた場所に残し、体のほうが進む（足が滑らない）。長さはメートル、角度はラジアン。x は進む向き（dir）をかけた画面の右、z は手前。

/** 1 歩の長さと、進む速さ（メートル/秒） */
export const GAITS: Record<GaitKind, { step: number; speed: number; face: number }> = {
  /** 音楽に乗って、拍に合わせて進む（指示書 G。速さは曲のテンポで決める） */
  beat: { step: 0.12, speed: 0.2, face: 0.4 },
};
/** 1 歩のうち、足が浮いているところ */
const LIFT = 0.14;
const LAND = 0.92;
/** 止まってから、足をそろえるまで（秒） */
export const GAIT_SETTLE = 0.45;

export interface Gait {
  kind: GaitKind;
  /** 進む向き（1 = 画面の右） */
  dir: 1 | -1;
  /** 進んだ長さと、全体の長さ */
  dist: number;
  total: number;
}

interface Foot {
  x: number;
  z: number;
  yaw: number;
  up: number;
  pitch: number;
}

export interface GaitState {
  /** 体の正面の向き（画面の右が +） */
  yaw: number;
  /** 歩の進み（整数部が何歩目か） */
  phase: number;
  /** いま浮いている足と、その進み（0〜1） */
  swing: "left" | "right";
  u: number;
  /** 蹴り出している度合い */
  kick: number;
  /** 体から見た足の場所のずれ（立っているときの場所から。forward は前、left は体の左） */
  feet: Record<"left" | "right", { forward: number; left: number; up: number; pitch: number; yaw: number }>;
  /** 足をそろえ終えるまで 1 → 0 */
  weight: number;
}

const ease = (t: number) => {
  const u = clamp(t, 0, 1);
  return u * u * (3 - 2 * u);
};

/** 歩きの種類と進みで決まる、体の正面の向き */
export function gaitYaw(kind: GaitKind, dir: 1 | -1, _phase: number): number {
  return GAITS[kind].face * dir;
}

export class GaitWalker {
  private feet: Record<"left" | "right", Foot> | null = null;
  private from: Foot | null = null;
  private index = -1;
  private rested = 0;
  private last: { gait: Gait; yaw: number } | null = null;

  /** half は骨盤の真ん中から足までの横の長さ（メートル） */
  constructor(private readonly half: number) {}

  /** yawNow は、いまの体の向き。gait が null なら、足をそろえて終わる */
  update(dt: number, gait: Gait | null, yawNow: number): GaitState | null {
    if (gait && (!this.last || gait.dist < this.last.gait.dist - 1e-6 || gait.kind !== this.last.gait.kind || gait.dir !== this.last.gait.dir)) {
      this.start(yawNow);
    }
    if (gait) {
      this.rested = 0;
      this.last = { gait: { ...gait }, yaw: yawNow };
    } else {
      if (!this.last) return null;
      this.rested += dt;
      if (this.rested >= GAIT_SETTLE) {
        this.last = null;
        this.feet = null;
        return null;
      }
    }
    const g = this.last!.gait;
    const { step: want } = GAITS[g.kind];
    const steps = Math.max(2, Math.round(g.total / want));
    const step = g.total / steps;
    const phase = Math.min(steps, g.dist / step);
    const yaw = gaitYaw(g.kind, g.dir, phase);
    const n = Math.min(steps - 1, Math.floor(phase));
    const f = phase - n;
    // 進む側の足から出す
    const first = g.dir > 0 ? "left" : "right";
    const other = first === "left" ? "right" : "left";
    const swing = n % 2 === 0 ? first : other;
    const feet = this.feet!;
    while (this.index < n) {
      // 前の歩の足を、着いた場所に置ききる
      if (this.index >= 0) this.place(g, step, steps, this.index, this.index % 2 === 0 ? first : other, 1);
      this.index++;
      this.from = { ...feet[this.index % 2 === 0 ? first : other] };
    }
    const u = clamp((f - LIFT) / (LAND - LIFT), 0, 1);
    const kick = this.place(g, step, steps, n, swing, u);

    const weight = gait ? 1 : 1 - ease(this.rested / GAIT_SETTLE);
    const bodyX = g.dist * g.dir;
    const at = (side: "left" | "right") => {
      const p = feet[side];
      const dx = p.x - bodyX;
      const dz = p.z;
      // 体の左は、画面の (cos yaw, -sin yaw)、前は (sin yaw, cos yaw)（x：右、z：手前）
      const left = dx * Math.cos(yawNow) - dz * Math.sin(yawNow) - this.rest(side);
      const forward = dx * Math.sin(yawNow) + dz * Math.cos(yawNow);
      const turn = Math.atan2(Math.sin(p.yaw - yawNow), Math.cos(p.yaw - yawNow));
      // 止まるときは、ずれている足を軽く上げて、体の下へ寄せる
      const settle = gait ? 0 : Math.sin(Math.PI * clamp(this.rested / GAIT_SETTLE, 0, 1)) * Math.min(0.03, Math.hypot(left, forward) * 0.3);
      return { forward: forward * weight, left: left * weight, up: p.up * weight + settle, pitch: p.pitch * weight, yaw: clamp(turn, -0.7, 0.7) * weight };
    };
    return { yaw, phase, swing, u, kick: kick * weight, feet: { left: at("left"), right: at("right") }, weight };
  }

  private rest(side: "left" | "right") {
    return side === "left" ? this.half : -this.half;
  }

  private start(yaw: number) {
    const foot = (side: "left" | "right"): Foot => ({
      x: this.rest(side) * Math.cos(yaw), z: -this.rest(side) * Math.sin(yaw), yaw, up: 0, pitch: 0,
    });
    this.feet = { left: foot("left"), right: foot("right") };
    this.from = null;
    this.index = -1;
    this.rested = 0;
  }

  /** n 歩目の足 side を、進み u（0〜1）の場所に置く。蹴り出している度合いを返す */
  private place(g: Gait, step: number, steps: number, n: number, side: "left" | "right", u: number): number {
    const feet = this.feet!;
    const from = this.from ?? feet[side];
    // 着くときの体の場所。足は、その半歩前に置く。止まるところより先へは出さない
    const bodyX = Math.min(g.total, (n + 1) * step) ;
    const ahead = Math.min(g.total, bodyX + step / 2) * g.dir;
    const yaw = gaitYaw(g.kind, g.dir, Math.min(steps, n + 1.5));
    const x = ahead + this.rest(side) * Math.cos(yaw);
    const z = -this.rest(side) * Math.sin(yaw);
    let up = 0.045;
    let pitch = 0;
    let kick = 0;
    if (g.kind === "beat") up = 0.035;
    const k = ease(u);
    const swing = Math.sin(Math.PI * u);
    kick = ease(kick);
    pitch = u <= 0 || u >= 1 ? 0 : 0.35 * Math.sin(Math.PI * Math.min(1, u * 2)) * (u < 0.5 ? 1 : 0) - 0.25 * swing * (u > 0.5 ? 1 : 0) - 0.35 * kick;
    feet[side] = {
      x: from.x + (x - from.x) * k + g.dir * 0.13 * kick,
      z: from.z + (z - from.z) * k,
      yaw: from.yaw + (yaw - from.yaw) * k,
      up: up * swing + 0.075 * kick,
      pitch,
    };
    return kick;
  }
}

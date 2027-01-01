import type { Motion } from "../character";
import { keys, poseArmTo, type ArmShape } from "./idle-pose";
import { addRotation, type Pose, TYPING_FINGERS } from "./motion";

// ani_ポケットにしまう：閉じたタブ・ウィンドウが、その場で紙になる →
// NEMU. がそちらへ右手をかざしながら、紙がすぐに一度ふくらんでから、ぽんっと小さくなる（きらきらが散る）→
// 小さな粒になって弧を描き、腰のポーチへ飛びこむ → ポーチがきらっと光り、NEMU. が小さくはねて、ポーチをぽんとたたく。

/** 全体の長さ（秒） */
export const POCKET_TIME = 1.95;
/**
 * ふくらむ・縮む・ポーチへ飛ぶ（秒）。紙が出てから止まって見える時間が長いと重たく見えるので（#369）、
 * 手を上げきるのを待たずに、出てすぐふくらみはじめる
 */
const SQUASH: [number, number] = [0.08, 0.2];
const SHRINK: [number, number] = [0.2, 0.36];
const FLY: [number, number] = [0.36, 0.68];
/** 続けて閉じた紙を、手もとの紙に重ねて束にできるのは、紙が縮みはじめるまで（秒）。それより後に届いた分は、しまい終えてからまとめてしまう */
export const POCKET_JOIN_UNTIL = SHRINK[0];
/** 紙がポーチに入りきる（秒）。ここより前に閉じたタブが戻ったら、しまうのをやめる。後なら、しまい終えている */
export const POCKET_STORED = FLY[1];
/** はねる（秒）と高さ（メートル） */
const HOP: [number, number] = [0.68, 1.08];
const HOP_HEIGHT = 0.06;
/** ポーチをたたく（秒） */
const PAT: [number, number] = [0.94, 1.24];

/** 腕の形（並びは idle-pose.ts の ArmShape）。REACH：右手を紙のほうへかざす。POUCH：右手を腰のポーチに当てる */
export const POCKET_SHAPES: { REACH: ArmShape; POUCH: ArmShape } = {
  REACH: [0.1, -0.95, 0.35, 0, 0.6, 0, 0.3, 0],
  POUCH: [-0.2, 0.15, 0.6, 0, 0.3, 0, 0, 0],
};

/** 紙と、きらきらの様子。画面の上に重ねて描く（pocket-view.ts）。体を描くキャンバスは NEMU. のまわりしか写さないので、遠くのウィンドウの場所は描けない */
export interface PocketPop {
  /** 見えている度合い（0〜1） */
  show: number;
  /** ふくらむ（0〜1〜0）・縮む（0〜1）・ポーチへ飛ぶ（0〜1）進み */
  squash: number;
  shrink: number;
  fly: number;
  /** 束（続けて閉じた紙）の端がそろった度合い（0〜1。ふくらむまでにそろう） */
  align: number;
  /** 紙が縮んだところ・ポーチで散るきらきらの進み（0〜1。0 と 1 では見えない） */
  burst: number;
  pouchBurst: number;
}

const span = (t: number, [a, b]: [number, number]) => keys(t, [[a, 0], [b, 1]]);
const linear = (t: number, [a, b]: [number, number]) => Math.min(1, Math.max(0, (t - a) / (b - a)));

/** 紙ときらきらの、時間 t（秒）のときの様子 */
export function popTimeline(t: number): PocketPop {
  const shrink = span(t, SHRINK);
  return {
    show: keys(t, [[0, 0.6], [0.05, 1]]) * (t < FLY[1] ? 1 : 0),
    squash: Math.sin(Math.PI * linear(t, SQUASH)) * (1 - shrink),
    shrink,
    fly: span(t, FLY),
    align: span(t, [0, SQUASH[0] + 0.06]),
    burst: linear(t, [SHRINK[1] - 0.06, SHRINK[1] + 0.4]),
    pouchBurst: linear(t, [FLY[1] - 0.02, FLY[1] + 0.35]),
  };
}

/** 体の動き。腰を上げる量（はねる。メートル）を返す */
export function posePocket(pose: Pose, m: Motion): number {
  const p = m.pocket;
  if (!p) return 0;
  const t = p.t;
  const S = POCKET_SHAPES;
  const reach = keys(t, [[0, 0], [0.16, 1], [0.36, 1], [0.6, 0]]);
  const pouch = keys(t, [[0.36, 0], [0.66, 1], [1.34, 1], [1.79, 0]]);
  // かざす手は、紙が縮むときに少し握る
  const grip = keys(t, [[0.14, 0], [0.29, 1], [0.49, 0]]);
  poseArmTo(pose, "right", S.REACH, reach);
  poseArmTo(pose, "right", S.POUCH, pouch);
  for (const finger of TYPING_FINGERS) {
    addRotation(pose, `right${finger}Proximal`, 0, 0, 0.6 * grip * reach);
    addRotation(pose, `right${finger}Intermediate`, 0, 0, 0.7 * grip * reach);
  }
  // ぽんとたたく
  const pat = t > PAT[0] && t < PAT[1] ? Math.sin(((t - PAT[0]) / (PAT[1] - PAT[0])) * Math.PI) : 0;
  addRotation(pose, "rightLowerArm", 0, 0.45 * pat * pouch, 0);
  // 左手はバランスをとって少し開く
  poseArmTo(pose, "left", [0, 0.25, 0.2, 0, 0, 0, 0, 0], reach);
  // 目で追う：紙を見上げる → ポーチをのぞく → はねるときは前を向いてにっこり
  const yaw = p.from ? Math.max(-0.7, Math.min(0.7, Math.atan2(p.from.dx, 0.6))) : 0;
  const lookUp = p.from ? Math.max(-0.35, Math.min(0.2, -Math.atan2(p.from.above - 1.3, 1.2))) : -0.25;
  const look = keys(t, [[0, 0], [0.1, 1], [0.36, 1], [0.54, 0]]);
  const down = keys(t, [[0.4, 0], [0.64, 1], [0.79, 0.3], [1.04, 0.8], [1.34, 0]]);
  addRotation(pose, "head", lookUp * look + 0.4 * down, yaw * look * 0.8 - 0.3 * down, 0);
  addRotation(pose, "spine", -0.04 * look + 0.08 * down, 0, 0);
  const hop = linear(t, HOP);
  const rise = hop > 0 && hop < 1 ? Math.sin(hop * Math.PI) * HOP_HEIGHT : 0;
  return rise;
}

import { reachEase } from "./gesture/play";

// 拍に合わせてくり返す動きを、人の動きに見せるための道具（「曲にノル」の腕と上体。使うのは groove-pose.ts と dance-pose.ts）。
//
// 人のくり返しの動きは、機械のものと次のところが違う（調べた資料は docs/records/2026 の「曲にノル動きを人らしく」）：
// - 打つほうは速く、戻すほうはゆっくり。行きと帰りで、少し違う道を通る
// - 体の真ん中に近いところ（肩・ひじ）が先に動き、手首と指があとからついてくる
// - 左右の手は、大きさも時刻も少しずつ違う。同じ動きでも、毎回少しずつ違う
// ずれは拍の番号から決める（乱数を持たない）ので、コマごとに震えず、拍が少し前後しても飛ばない

/** n 回めのずれ（-1〜1。真ん中が出やすい）。salt は、ずれの種類 */
export function chance(n: number, salt: number): number {
  const roll = (k: number) => {
    const h = Math.sin(n * 127.1 + salt * 311.7 + k * 74.7) * 43758.5453;
    return h - Math.floor(h);
  };
  return roll(0) + roll(1) - 1;
}

/** 拍とともに、なめらかに移り変わるずれ（-1〜1）。every 拍ごとに、次のずれへ移る */
export function wander(b: number, salt: number, every = 1): number {
  const n = Math.floor(b / every);
  return chance(n, salt) + (chance(n + 1, salt) - chance(n, salt)) * reachEase(b / every - n);
}

const softly = (t: number) => t * t * (3 - 2 * t);

/** 0 より上だけを通す。0 から折れずに、edge くらいの幅でなめらかに立ち上がる */
export const above = (x: number, edge: number) => (x <= 0 ? 0 : (x * x) / (x + edge));

/** 打つ動き（手拍子）の、開いている度合い（0〜1）。拍ちょうどで当たり、hold 拍だけ触れたまま、top まで（拍の進み）でゆっくり開き、だんだん速くなって、
 * 当たる直前にふわっとゆるめて次の拍で当たる（いちばん速いまま止めると、ひじがカクッとなる） */
export function strike(b: number, hold: number, top: number): number {
  const u = b - Math.floor(b);
  if (u < hold) return 0;
  if (u < top) return reachEase((u - hold) / (top - hold));
  return 1 - softly(((u - top) / (1 - top)) ** 1.5);
}

/** 振り下ろす動きの 1 拍の中の進み。拍ちょうどでいちばん下。上げるほうが、下ろすほうより少し長い。角度（ラジアン）で返す */
export function beatTurn(b: number): number {
  const u = 2 * Math.PI * b;
  return u - 0.19 * (1 - Math.cos(u));
}
/** 下にいる度合い（0〜1。拍ちょうどで 1） */
export const downAt = (b: number) => (1 + Math.cos(beatTurn(b))) / 2;
/** 上へ動いている速さ（-1〜1。マイナスで下へ） */
export const risingAt = (b: number) => Math.sin(beatTurn(b));

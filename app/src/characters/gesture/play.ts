import type { GestureTake } from "./script";

// 1 回分のしぐさ（GestureTake）の、時刻 t での進み。骨は知らない（当てるのは idle-pose.ts と humanoid.ts）。

/** 人の手の動きの速さの形（始めと終わりの速さも加速も 0 になる、なめらかな山） */
export function reachEase(t: number): number {
  const u = Math.min(1, Math.max(0, t));
  return u * u * u * (10 - 15 * u + 6 * u * u);
}

export interface GestureState {
  /** 手の進み（0 で下ろしたところ、1 で触る場所） */
  hand: number;
  /** 下ろしている途中 */
  back: boolean;
  /** 頭・上体の進み（手より先に動きだし、手より遅れて戻る） */
  head: number;
  body: number;
  /** 触る場所からの、指先のずれ（メートル。頭の表面に沿って、横・縦） */
  rub: [number, number];
  /** 指の曲げ（-1〜1。かくたびに曲げ伸ばしする） */
  finger: number;
  /** 指先が表面から離れている長さの割合（1 で離れている、0 で触っている） */
  lift: number;
}

export function gestureAt(take: GestureTake, t: number): GestureState {
  const start = take.lead;
  const touch = start + take.raise;
  const rubFrom = touch + take.before;
  const rubTo = rubFrom + take.strokes.reduce((sum, s) => sum + s.time, 0);
  const leave = rubTo + take.after;
  const back = t > leave;
  const hand = back ? 1 - reachEase((t - leave) / take.lower) : reachEase((t - start) / take.raise);
  // 頭は手より先に始まり、手が離れてから少し遅れて戻る
  const head = reachEase(t / (take.lead + take.raise * 0.85)) * (1 - reachEase((t - leave - 0.12) / (take.lower * 0.95)));
  const body = reachEase((t - start * 0.6) / (take.raise * 1.1)) * (1 - reachEase((t - leave - 0.05) / take.lower));
  let wave = 0;
  let from = rubFrom;
  let reach = 0;
  for (const s of take.strokes) {
    if (t >= from && t < from + s.time) {
      wave = Math.sin(((t - from) / s.time) * Math.PI * 2);
      reach = s.reach;
    }
    from += s.time;
  }
  const move = (wave * reach) / 2;
  return {
    hand,
    back,
    head,
    body,
    rub: [Math.sin(take.angle) * move, Math.cos(take.angle) * move],
    finger: wave,
    lift: 1 - reachEase((hand - 0.8) / 0.2),
  };
}

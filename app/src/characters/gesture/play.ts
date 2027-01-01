import type { GestureTake } from "./script";

// 1 回分のしぐさ（GestureTake）の、時刻 t での進み。骨は知らない（当てるのは idle-pose.ts と humanoid.ts）。

/** 人の手の動きの速さの形（始めと終わりの速さも加速も 0 になる、なめらかな山） */
export function reachEase(t: number): number {
  const u = Math.min(1, Math.max(0, t));
  // 1 の手前で、計算の丸めで 1 をわずかに超えることがある（1e-15 ほど）。超えると、使う側の平方根が NaN になる
  return Math.min(1, u * u * u * (10 - 15 * u + 6 * u * u));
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
  const leave = touch + take.stay;
  const back = t > leave;
  const hand = !take.uses ? 0 : back ? 1 - reachEase((t - leave) / take.lower) : reachEase((t - start) / take.raise);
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

/** 時刻と値の並び（[秒, 値]）を、なめらかにつなぐ */
function along(t: number, points: readonly (readonly [number, number])[]): number {
  let [from, value] = points[0]!;
  for (const [at, to] of points.slice(1)) {
    if (t < at) return value + (to - value) * reachEase((t - from) / (at - from));
    from = at;
    value = to;
  }
  return value;
}

/** あくび：息を吸った度合い（口の開き・胸・首）と、いちばん開いたところのふるえ */
export function yawnAt(take: GestureTake, t: number): { inhale: number; tremble: number; done: boolean } {
  const { open, stay, out, depth, shake } = take.extra as Record<string, number>;
  const full = open! + stay!;
  const inhale = depth! * along(t, [[0, 0], [open!, 1], [full, 1], [full + out!, 0]]);
  const tremble = Math.sin(t * 14) * shake! * along(t, [[open!, 0], [open! + stay! * 0.25, 1], [open! + stay! * 0.75, 1], [full, 0]]);
  return { inhale, tremble, done: t > full + out! * 0.5 };
}

/** 咳：胸が縮んでいる度合い（速く縮んで、ゆっくり戻る）と、終わってから息を整える度合い */
export function coughAt(take: GestureTake, t: number): { hit: number; calm: number } {
  const hit = take.hits.reduce((sum, h) => {
    const x = t - h.at;
    return x > 0 ? sum + h.amp * Math.min(1, x / 0.05) * Math.exp(-Math.max(0, x - 0.05) / 0.16) : sum;
  }, 0);
  const last = take.hits.at(-1)!.at + 0.3;
  const calm = take.extra.calm!;
  return { hit, calm: along(t, [[last, 0], [last + calm * 0.45, 1], [last + calm, 0]]) };
}

/** きょろきょろ：体と頭の向き（1 で最初に見る側、マイナスで反対側）と、見上げる・見下ろす角度（ラジアン）。頭は、体より少し遅れて反対側へ移る */
export function lookAt(take: GestureTake, t: number): { turn: number; head: number; nod: number } {
  const { go, stay, cross, stay2, home, first, second, lag, up, up2 } = take.extra as Record<string, number>;
  const a = take.lead + go!;
  const b = a + stay!;
  const c = b + cross!;
  const d = c + stay2!;
  const points = (late: number, x: number, y: number) =>
    [[take.lead * 0.5, 0], [a, x], [b + late, x], [c + late, y], [d + late * 0.5, y], [d + home!, 0]] as const;
  return { turn: along(t, points(0, first!, -second!)), head: along(t, points(lag!, first!, -second!)), nod: along(t, points(lag!, up!, up2!)) };
}

import * as THREE from "three";
import type { Low } from "../character";
import { clamp } from "../stage";
import { DROP_HOP, DROP_SPEED, GRAVITY, HOP_AIR, HOP_HEIGHT, HOP_LAND, HOP_READY } from "./timing";

// 低いところを押す動きの段取りの型と、動きの曲線などの小さな道具（actor.ts とその下の actor/ のファイルで使う）。

/**
 * 低いところを押す動きの進み。steps を順に進める（時間が null の段は、release が来るまで）。
 * kind は、いま見せている動き（腹ばいで届かなければ、途中で edge から drop に替わる）
 */
export interface LowPress {
  kind: Low["kind"];
  side: 1 | -1;
  steps: [LowStep, number | null][];
  /** いまの段と、その段に入ってからの時間（秒） */
  at: number;
  t: number;
  /** 腹ばいで、届くまでにのりだす度合い（0〜1） */
  lean: number;
  /** とびおりるとき：跳ぶ前の足もと（CSS ピクセル）と着地する場所、落ちる高さ（メートル）、宙にいる時間（秒）、床からの高さの移り変わり */
  /** とびおりるときに決める。toX は押した場所の横、pass はそこを通りすぎるまでの時間（秒） */
  fall?: { fromX: number; toX: number; pass: number; height: number; air: number; lift: (t: number) => number };
}
export type LowStep =
  | "down"
  | "poke"
  | "hold"
  | "back"
  | "up"
  | "kneel"
  | "flop"
  | "dropLower"
  | "dropSettle"
  | "dropTap"
  | "dropTapBack"
  | "reach"
  | "wave"
  | "lean"
  | "strain"
  | "unreach"
  | "getup"
  | "ready"
  | "air"
  | "land";

/**
 * height（メートル）の高さからとびおりるときの、床からの高さの移り変わり（lift。t は跳んでからの秒）と、着地するまでの時間（air）。
 * 小さく跳び上がってから、重力で落ちる。落ちる速さは、空気を受けて DROP_SPEED に近づく
 */
export function fallCurve(height: number): { air: number; lift: (t: number) => number } {
  const step = 1 / 240;
  const drag = GRAVITY / (DROP_SPEED * DROP_SPEED);
  const samples = [height];
  let h = height;
  let v = Math.sqrt(2 * GRAVITY * DROP_HOP); // 上向きがプラス
  while (h > 0 && samples.length < 240 * 20) {
    v += (-GRAVITY + (v < 0 ? drag * v * v : 0)) * step;
    h += v * step;
    samples.push(Math.max(0, h));
  }
  const air = (samples.length - 1) * step;
  return {
    air,
    lift: (t) => {
      const i = clamp(t / step, 0, samples.length - 1);
      const n = Math.floor(i);
      const a = samples[n]!;
      return a + ((samples[Math.min(n + 1, samples.length - 1)]! - a) * (i - n));
    },
  };
}

/** はねる（hop）の様子。lift は床からの高さ（メートル）、bend はひざの曲げ、air は宙にいる度合い、arms は腕が浮く度合い（どれも 0〜1） */
export interface HopShape {
  lift: number;
  bend: number;
  air: number;
  arms: number;
}

/**
 * はねてから t 秒の形：軽くかがむ → 床をけって、重力のとおりに上がって落ちる → ひざで受けとめて立つ。
 * 腕は体より少し遅れて浮き、着地のあとに下りる。size は高さの倍率
 */
export function hopAt(t: number, size = 1): HopShape {
  const arch = (u: number) => (u > 0 && u < 1 ? 4 * u * (1 - u) : 0);
  const air = arch((t - HOP_READY) / HOP_AIR);
  // かがみは、足が離れるときには伸びきっている。着地は、すばやく沈んで、ゆっくり立つ
  const ready = t < HOP_READY ? Math.sin(Math.PI * smooth(t / HOP_READY)) : 0;
  const land = clamp((t - HOP_READY - HOP_AIR) / HOP_LAND, 0, 1);
  const caught = land < 0.28 ? smooth(land / 0.28) : 1 - smooth((land - 0.28) / 0.72);
  return {
    lift: HOP_HEIGHT * size * air,
    bend: 0.3 * ready + 0.34 * size * caught,
    air,
    arms: smooth((t - HOP_READY * 0.7) / 0.2) * (1 - smooth((t - HOP_READY - HOP_AIR * 0.72) / 0.34)),
  };
}

/** 0〜1 を、動き始めと止まる前がゆっくりになるように曲げる */
export function smooth(t: number): number {
  const u = clamp(t, 0, 1);
  return u * u * (3 - 2 * u);
}

/** クリックに向かって最初は二次曲線で加速し、後半は対称に減速する。 */
export function easeClick(t: number): number {
  const u = clamp(t, 0, 1);
  return u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) ** 2;
}

/** 体のメッシュがみな影を落とすようにする（影をつけていないあいだは、何もしない） */
export function castShadow(object: THREE.Object3D) {
  object.traverse((o) => {
    o.castShadow = true;
    skipOutlineShadow(o);
  });
}

/**
 * アウトライン（MToon が、同じ形を少しふくらませてもう 1 回描く分）は、影を作る絵には描かない。
 * 体と同じ形なので影は変わらず、影を作るときに描く三角形が半分になる。
 * three.js は影を作る絵をマテリアルの組（group）ごとに描くので、アウトラインの組のときだけ、描く範囲を空にする
 */
function skipOutlineShadow(o: THREE.Object3D) {
  const mesh = o as THREE.Mesh;
  if (!mesh.isMesh || !Array.isArray(mesh.material)) return;
  // group は、型では THREE.Group だが、実際に渡ってくるのは geometry.groups の 1 つ（{ start, count, materialIndex }）
  const outline = (group: unknown) => {
    const index = (group as { materialIndex?: number } | null)?.materialIndex;
    const material = Array.isArray(mesh.material) && index !== undefined ? mesh.material[index] : undefined;
    return (material as { isOutline?: boolean } | undefined)?.isOutline === true;
  };
  let count = Infinity;
  mesh.onBeforeShadow = (_renderer, _object, _camera, _shadowCamera, geometry, _material, group) => {
    if (!outline(group)) return;
    count = geometry.drawRange.count;
    geometry.drawRange.count = -1; // 描く範囲が空になり、three.js は何も描かずに戻る
  };
  mesh.onAfterShadow = (_renderer, _object, _camera, _shadowCamera, geometry, _material, group) => {
    if (outline(group)) geometry.drawRange.count = count;
  };
}

/**
 * 歩く速さの変わり方。人が歩き出す・止まるときのように、だんだん速くなって、一定の速さで歩き、だんだん遅くなって止まる。
 * 近い場所へは、速くなりきる前に遅くなりはじめる（短い距離ほど、ゆっくり・短い時間で着く）
 */
export interface WalkPlan {
  /** 着くまでの時間（秒） */
  time: number;
  /** 歩き出してから t 秒で進んでいる距離 */
  at(t: number): number;
}

/**
 * dist だけ歩く計画を立てる。cruise は一定の速さ、v0 は歩き出すときにもう出ている速さ（同じ向きへ歩いている途中で行き先が変わったとき）。
 * accel・decel は、止まっているところから cruise になるまで・cruise から止まるまでの時間（秒）
 */
export function planWalk(dist: number, cruise: number, v0: number, accel: number, decel: number): WalkPlan {
  if (dist <= 0 || cruise <= 0) return { time: 0, at: () => 0 };
  v0 = clamp(v0, 0, cruise);
  // いちばん速いときの速さ：近い場所へは cruise まで上げない
  let peak = cruise;
  const ramps = (accel * (cruise * cruise - v0 * v0) + decel * cruise * cruise) / (2 * cruise);
  if (dist < ramps) peak = Math.sqrt((2 * cruise * dist + accel * v0 * v0) / (accel + decel));
  let up: number;
  let down: number;
  if (peak <= v0) {
    // もう出ている速さから、そのまま止まる
    peak = v0;
    up = 0;
    down = (2 * dist) / v0;
  } else {
    up = (accel * (peak - v0)) / cruise;
    down = (decel * peak) / cruise;
  }
  const d1 = ((v0 + peak) / 2) * up;
  const d3 = (peak / 2) * down;
  const hold = Math.max(0, (dist - d1 - d3) / peak);
  const time = up + hold + down;
  return {
    time,
    at(t: number) {
      if (t <= 0) return 0;
      if (t >= time) return dist;
      if (t < up) {
        const u = t / up;
        return v0 * t + (peak - v0) * up * (u * u * u - (u * u * u * u) / 2);
      }
      if (t < up + hold) return d1 + peak * (t - up);
      const w = (t - up - hold) / down;
      return dist - d3 + peak * down * (w - w * w * w + (w * w * w * w) / 2);
    },
  };
}

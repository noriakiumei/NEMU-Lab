import * as THREE from "three";
import type { Pose } from "./motion";

// 体つきに合わせて、腕の形を直す（キャラごと）。
// 動きは、ネムの体（袖とすそが広い）に合わせて作ってある：腕を下ろした形は、T ポーズから 1.2 ラジアン下げたところで、
// 体から 21° ほど開いている。体が細いキャラにそのまま使うと、下ろした腕が体から浮いて見える。
// そこで、動きを全部足し終わったあとに、下ろしている腕だけを体へ寄せる（上げた腕・前へ出した腕は、そのまま）。
// 骨の決まりは motion.ts（腕は T ポーズから。右腕は z をプラス、左腕はマイナスに回すと下がる）。

/** キャラごとの腕の合わせ方。決めていないキャラは、動きのまま（ネムは決めていない） */
export interface ArmFit {
  /** 下ろした腕を、体へ寄せる角度（ラジアン） */
  tuck: number;
  /** 寄せたあとの腕が、これより体に近づかないようにする角度（T ポーズから下げた角度。π/2 で真下）。袖が体にめりこまないところ */
  limit: number;
  /**
   * 腰かけて、ふちに手をつく腕の形（sit-pose.ts の HANDS と同じ並び）：腕を後ろへ引く角度、体から開く角度（マイナスで開く）、
   * ひじ、手首を上へ反らす角度。省くと、ネムと同じ形
   */
  seatHands?: { back: number; open: number; elbow: number; wrist: number };
}

/** 腕を下ろしているとみなす範囲：T ポーズから下げた角度（これより上げた腕は寄せない）と、前後へ振った角度（これより振った腕は寄せない） */
const DOWN = { from: 0.55, full: 1.0 };
const SWING = { full: 0.5, none: 1.1 };
/**
 * うしろへ振った腕（歩くときなど）は、手がお尻のうしろ（しっぽ）を通るので、寄せる量を減らす：
 * うしろへ振った角度が from から full までで、寄せる量を keep 倍まで減らす
 */
const BACK = { from: 0.05, full: 0.27, keep: 0.35 };

/** 動きを全部足し終わった形（pose）の、下ろしている腕を、体へ寄せる */
export function fitArms(pose: Pose, fit: ArmFit) {
  for (const [bone, sign] of [["rightUpperArm", 1], ["leftUpperArm", -1]] as const) {
    const r = pose[bone];
    if (!r) continue;
    const down = sign * r.z;
    const hanging =
      THREE.MathUtils.smoothstep(down, DOWN.from, DOWN.full) *
      (1 - THREE.MathUtils.smoothstep(Math.abs(r.x), SWING.full, SWING.none)) *
      (1 - (1 - BACK.keep) * THREE.MathUtils.smoothstep(r.x, BACK.from, BACK.full));
    if (hanging <= 0) continue;
    // もう limit より体に寄っている腕（動きが自分で寄せた腕）は、そこから動かさない
    r.z = sign * Math.max(down, Math.min(down + fit.tuck * hanging, fit.limit));
  }
}

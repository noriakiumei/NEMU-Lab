import type { Motion } from "../character";
import { keys, poseArmTo, type ArmShape } from "./idle-pose";
import { addRotation, bendLegs, type Pose, type Rig, TYPING_FINGERS } from "./motion";

// ani_たたんでしまう（ani_ポケットにしまう の別の版）：閉じたタブ・ウィンドウが手もとへ飛んでくる → 両手で受け取る → 上から下へ半分に折る →
// 右から左へもう半分に折る → 右手で腰のポーチ（ポケット）へ入れる → ぽんぽんと 2 回たたく → 立ち直る。
// 手もとまで飛んでくるあいだの紙は pocket-view.ts が画面に重ねて描き（体のキャンバスは NEMU. のまわりしか写さない）、
// 手に届いてからの紙は humanoid.ts の placeCard が 3D で置く。ここは骨の角度と、紙の進みを決める。

/** 全体の長さ（秒） */
export const POCKET_FOLD_TIME = 3.6;
/** 飛んでくる（始まり・手に届く） */
export const FOLD_FLY: [number, number] = [0.1, 0.75];
/** 1 回目（上を下へ）・2 回目（右を左へ）に折る */
const FOLD1: [number, number] = [0.85, 1.2];
const FOLD2: [number, number] = [1.3, 1.65];
/** 右手をポーチへ下ろす。紙がポーチに沈む */
const TO_POUCH: [number, number] = [1.75, 2.25];
const SINK: [number, number] = [2.1, 2.4];
/** 続けて閉じた紙を、手もとの紙に重ねて束にできるのは、右手をポーチへ下ろしはじめるまで（秒） */
export const FOLD_JOIN_UNTIL = TO_POUCH[0];
/** 紙がポーチに沈みきる（秒）。ここより前に閉じたタブが戻ったら、しまうのをやめる */
export const FOLD_STORED = SINK[1];
/** ぽんぽんとたたく */
const PATS: [number, number] = [2.45, 3.0];

/**
 * 腕の形（並びは idle-pose.ts の ArmShape）。
 * HOLD：両手を胸の前に出し、紙の左右の端を持つ。POUCH：右手を腰のポーチのふたの上に当てる
 */
export const FOLD_SHAPES: { HOLD: ArmShape; POUCH: ArmShape; FOLD_IN: ArmShape } = {
  HOLD: [0.45, -0.6, 1.25, 0.3, 0.75, 0, 0.5, 0],
  POUCH: [-0.2, 0.15, 0.6, 0, 0.3, 0, 0, 0],
  FOLD_IN: [0, -0.15, 0.25, 0, 0, 0, 0, 0],
};

/** 紙の様子。humanoid.ts が手の場所に合わせて置く */
export interface PocketCard {
  /** 見えている度合い（0〜1） */
  show: number;
  /** 飛んでくる進み（0 = 閉じた場所、1 = 手の中） */
  fly: number;
  /** 1 回目・2 回目に折った度合い（0〜1） */
  fold1: number;
  fold2: number;
  /** 両手の真ん中から右手へ移る度合い（0〜1） */
  toRight: number;
  /** ポーチに沈んだ度合い（0〜1。1 で見えなくなる） */
  sink: number;
}

export interface PocketResult {
  /** 手を体の前に出している度合い（少し横を向く） */
  front: number;
  /** 腰が下がった量（メートル） */
  drop: number;
  card: PocketCard | null;
}

const span = (t: number, [a, b]: [number, number]) => keys(t, [[a, 0], [b, 1]]);

export function posePocketFold(pose: Pose, rig: Rig, m: Motion): PocketResult {
  const p = m.pocket;
  if (!p) return { front: 0, drop: 0, card: null };
  const t = p.t;
  const S = FOLD_SHAPES;
  // 両手で持つ。左手は右手が離れるころに下ろす
  const holdL = keys(t, [[0.25, 0], [0.7, 1], [1.75, 1], [2.05, 0]]);
  const holdR = keys(t, [[0.25, 0], [0.7, 1], [1.75, 1], [2.15, 0]]);
  const pouch = keys(t, [[1.75, 0], [2.25, 1], [3.1, 1], [3.5, 0]]);
  const fold2 = span(t, FOLD2);
  // 2 回目に折るとき、右手を左手のほうへ寄せて、また戻す
  const fold2Hand = Math.sin(Math.PI * fold2) * holdR;
  poseArmTo(pose, "left", S.HOLD, holdL);
  poseArmTo(pose, "right", S.HOLD, holdR);
  poseArmTo(pose, "right", S.FOLD_IN, fold2Hand);
  poseArmTo(pose, "right", S.POUCH, pouch);
  // 紙を持つ手：指を軽く曲げて、紙の端をつまむ形にする（指先が前へ突き出ないように）
  for (const side of ["left", "right"] as const) {
    const g = side === "left" ? holdL : Math.max(holdR, pouch);
    const mirror = side === "right" ? 1 : -1;
    for (const finger of TYPING_FINGERS) {
      addRotation(pose, `${side}${finger}Proximal`, 0, 0, mirror * 0.5 * g);
      addRotation(pose, `${side}${finger}Intermediate`, 0, 0, mirror * 0.6 * g);
      addRotation(pose, `${side}${finger}Distal`, 0, 0, mirror * 0.35 * g);
    }
  }
  // 1 回目に折るとき、両手首を返して上の端を手前へ倒す
  const fold1 = span(t, FOLD1);
  const flick = Math.sin(Math.PI * fold1);
  // 左手は紙の端を支えたまま、右手が上の端をつまんで、持ち上げてから手前へ折り下ろす（両手を同じ動きにしない）
  addRotation(pose, "leftHand", -0.08 * flick, 0, 0);
  addRotation(pose, "rightHand", -0.45 * flick, 0, 0);
  addRotation(pose, "rightUpperArm", -0.16 * flick, 0, -0.14 * flick);
  addRotation(pose, "rightLowerArm", 0, 0.18 * flick, 0);
  // 受け取った瞬間だけ、紙の重さで両ひじが少し下がる
  const catchW = keys(t, [[0.68, 0], [0.78, 1], [0.98, 0]]);
  addRotation(pose, "leftUpperArm", 0.1 * catchW, 0, -0.07 * catchW);
  addRotation(pose, "rightUpperArm", 0.1 * catchW, 0, 0.07 * catchW);
  addRotation(pose, "spine", 0.03 * catchW, 0, 0);
  // 束の端をそろえる（2 枚以上）：両手を小さく 2 回落として、とんとん
  const tap = Math.max(0, Math.sin((p.align ?? 0) * Math.PI * 4)) * ((p.align ?? 0) < 1 ? 1 : 0);
  for (const side of ["left", "right"] as const) addRotation(pose, `${side}UpperArm`, 0.16 * tap, 0, 0);
  // ぽんぽん：ひじから先で 2 回たたく
  const pat = t > PATS[0] && t < PATS[1] ? Math.sin(((t - PATS[0]) / (PATS[1] - PATS[0])) * Math.PI * 2) ** 2 : 0;
  addRotation(pose, "rightLowerArm", 0, 0.45 * pat * pouch, 0);
  // 目で紙を追う：はじめは飛んでくるほうを見上げ、たたむあいだは手もと、しまうときはポーチをのぞく
  const fly = span(t, FOLD_FLY);
  const up = keys(t, [[0, 0], [0.15, 1], [0.6, 0]]);
  const yaw = p.from ? Math.atan2(p.from.dx, 0.6) : 0;
  addRotation(pose, "head", -0.25 * up + 0.3 * holdR * (1 - pouch) + 0.45 * pouch - 0.1 * keys(t, [[3.1, 0], [3.25, 1], [3.45, 0]]),
    Math.max(-0.7, Math.min(0.7, yaw)) * up * 0.8 - 0.35 * pouch, 0);
  addRotation(pose, "spine", 0.06 * holdR + 0.12 * pouch, 0, 0);
  // 入れた紙の重みで、ポーチの側の腰がすっと下がってから戻る
  const sag = keys(t, [[2.3, 0], [2.45, 1], [2.8, 0]]);
  addRotation(pose, "hips", 0, 0, 0.035 * sag);
  addRotation(pose, "spine", 0, 0, -0.035 * sag);
  // 閉じたタブが戻った：手を止めて、閉じた場所のほうへ顔を上げる（提案1）
  if (p.back) addRotation(pose, "head", -0.35, Math.max(-0.5, Math.min(0.5, yaw)), 0);
  // ポーチをのぞくとき、ひざを少し曲げる
  const drop = bendLegs(pose, rig, 0.12 * pouch);
  const sink = span(t, SINK);
  return {
    front: Math.max(holdL, holdR) * (1 - pouch),
    drop,
    card: {
      show: (t >= FOLD_FLY[1] ? 1 : 0) * (1 - sink),
      fly,
      fold1,
      fold2,
      toRight: span(t, TO_POUCH),
      sink,
    },
  };
}

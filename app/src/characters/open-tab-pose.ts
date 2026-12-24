import type { Motion } from "../character";
import { keys, poseArmTo } from "./idle-pose";
import { addRotation, type Pose, TYPING_FINGERS } from "./motion";
import { POCKET_SHAPES } from "./pocket-pose";

// openTab（#344。名前はまだない。docs/motions.md の「名前のない動き」）：ani_ポケットにしまう の逆。
// 右手を腰のポーチに入れる → ポーチがきらっと光り、光る粒をつまみ出す → 新しいタブの場所へ腕を振って投げる →
// 粒が弧を描いて飛び、着いたところでぽんっとはじけて紙のタブに広がる（ここで本当のタブを開く）→ NEMU. が小さくうなずく → 紙が消える。
// 紙ときらきらは pocket-view.ts が画面に重ねて描く（ani_ポケットにしまう と同じ紙）。

/** 全体の長さ（秒） */
export const OPEN_TIME = 2.0;
/**
 * 粒がはじけて紙になる時（秒）。バックエンドは、この時に本当にタブを開く
 * （`app/src-tauri/src/perform.rs` の OPEN_POP。変えたら両方直す）
 */
export const OPEN_POP = 0.95;
/** ポーチが光る・粒が飛ぶ・紙に広がる・紙が消える（秒） */
const GLINT: [number, number] = [0.34, 0.7];
const FLY: [number, number] = [0.62, OPEN_POP];
const GROW: [number, number] = [OPEN_POP, 1.18];
const FADE: [number, number] = [1.5, 1.85];

/** 粒と紙と、きらきらの様子（pocket-view.ts が描く） */
export interface OpenTabPop {
  /** 見えている度合い（0〜1） */
  show: number;
  /** 1 は光る粒、0 は紙のタブ */
  speck: number;
  /** 紙に広がったときに、一度大きくなってから戻る（0〜1〜0） */
  squash: number;
  /** ポーチ（0）から新しいタブの場所（1）まで飛んだ進み */
  fly: number;
  /** はじけたところ・ポーチで光るきらきらの進み（0〜1。0 と 1 では見えない） */
  burst: number;
  pouchBurst: number;
}

const span = (t: number, [a, b]: [number, number]) => keys(t, [[a, 0], [b, 1]]);
const linear = (t: number, [a, b]: [number, number]) => Math.min(1, Math.max(0, (t - a) / (b - a)));

/** 粒と紙ときらきらの、時間 t（秒）のときの様子 */
export function openTabTimeline(t: number): OpenTabPop {
  return {
    show: keys(t, [[0.42, 0], [0.5, 1]]) * (1 - span(t, FADE)),
    speck: 1 - span(t, GROW),
    squash: Math.sin(Math.PI * linear(t, [GROW[0], GROW[1] + 0.2])),
    fly: span(t, FLY),
    burst: linear(t, [OPEN_POP - 0.02, OPEN_POP + 0.4]),
    pouchBurst: linear(t, GLINT),
  };
}

/** 体の動き */
export function poseOpenTab(pose: Pose, m: Motion) {
  const p = m.pocket;
  if (!p) return;
  const t = p.t;
  const S = POCKET_SHAPES;
  // 右手をポーチへ → 粒をつまんで、投げる先へ振り上げる → 紙を見とどけてから下ろす
  const pouch = keys(t, [[0.02, 0], [0.3, 1], [0.48, 1], [0.62, 0]]);
  const reach = keys(t, [[0.5, 0], [0.72, 1], [1.25, 1], [1.7, 0]]);
  const pinch = keys(t, [[0.32, 0], [0.42, 1], [0.64, 1], [0.7, 0]]);
  poseArmTo(pose, "right", S.POUCH, pouch);
  poseArmTo(pose, "right", S.REACH, reach);
  for (const finger of TYPING_FINGERS) {
    addRotation(pose, `right${finger}Proximal`, 0, 0, 0.6 * pinch);
    addRotation(pose, `right${finger}Intermediate`, 0, 0, 0.7 * pinch);
  }
  // 投げる瞬間に、手首から先をぴっと振る
  const flick = t > 0.58 && t < 0.78 ? Math.sin(((t - 0.58) / 0.2) * Math.PI) : 0;
  addRotation(pose, "rightLowerArm", 0, -0.4 * flick, 0);
  addRotation(pose, "rightHand", 0, 0, -0.5 * flick);
  // 左手はバランスをとって少し開く
  poseArmTo(pose, "left", [0, 0.25, 0.2, 0, 0, 0, 0, 0], reach);
  // 目で追う：ポーチをのぞく → 投げる先を見上げる → 紙に広がったら小さくうなずく
  const yaw = p.from ? Math.max(-0.7, Math.min(0.7, Math.atan2(p.from.dx, 0.6))) : 0;
  const lookUp = p.from ? Math.max(-0.35, Math.min(0.2, -Math.atan2(p.from.above - 1.3, 1.2))) : -0.25;
  const down = keys(t, [[0.04, 0], [0.24, 1], [0.48, 1], [0.62, 0]]);
  const look = keys(t, [[0.55, 0], [0.75, 1], [1.4, 1], [1.75, 0]]);
  const nod = t > OPEN_POP + 0.1 && t < OPEN_POP + 0.45 ? Math.sin(((t - OPEN_POP - 0.1) / 0.35) * Math.PI) : 0;
  addRotation(pose, "head", lookUp * look + 0.4 * down + 0.15 * nod, yaw * look * 0.8 - 0.3 * down, 0);
  addRotation(pose, "spine", 0.08 * down - 0.05 * look, 0, 0);
}

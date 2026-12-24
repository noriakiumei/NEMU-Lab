import type { Motion } from "../character";
import { poseArm } from "./idle-pose";
import { addRotation, bendLegs, type Pose, type Rig, shiftWeight } from "./motion";

// 人型が曲に合わせて揺れるとき（Motion.groove。#204）の骨の角度と顔。いつ・どのくらいかはアプリ（actor/groove.ts）が決める。
// 骨の決まりは motion.ts と idle-pose.ts（頭は x をプラスでうつむく。z をマイナスに回すと、体の上のほうが体の左＝画面の右へ傾く）。
//
// 見せ方（実際の人が、曲を聞きながら立ってノるときの動き）：
// - ひざ：拍ちょうどで沈み、拍のあとでゆっくり戻る。沈む前にすっと下りる（タメ）
// - 頭：ひざより少し遅れてうなずく（重い頭が体についてくる。フォロースルー）
// - 左右：2 拍で片方の足に体重を乗せかえ、乗っていない足のかかとが少し浮く。腰が横へ動き、上半身は体重を乗せた側へ少し傾く。
//   頭と腕は、腰より遅れて振れる（ふりこのように、あとからついてくる）
// - 横にゆったり（drift）：2 拍かけて片方の足に乗り、少しとどまってから、また 2 拍かけて反対の足へ。上半身は大きめに傾き、
//   頭と腕は、もっと遅れてついてくる。ひざはやわらかくゆるめたまま
// - 肩：沈んだあとに、少しはずむ
// - 腰をひねる（twist）・腰を左右に出して両腕を振る（swing）・その場で足踏み（march）：人が踊った記録から、周期・振れ幅・
//   体の部分どうしのずれを取り出して決めた（下の HUMAN の説明）。記録をそのまま再生はしない（NEMU. は腕が短く、コートが厚い）
// - 覚えた踊り（dance）は、ここではなく dance-pose.ts
// - 座っているとき（legs が 0）：脚は使わず、上半身でうなずき、左右に揺れる

/** 拍の前後で、体が沈んでいる形。拍ちょうどで 1。沈むのは速く（before 拍）、戻るのはゆっくり（after 拍）。x は拍の進み（0〜1） */
function pulse(x: number, before: number, after: number): number {
  const u = x - Math.floor(x);
  return Math.max(Math.exp(-((u / after) ** 2)), Math.exp(-(((1 - u) / before) ** 2)));
}

/** ひざを曲げる深さ（bendLegs の amount）。ふだん少しゆるめておき、拍で沈む */
const KNEE = { base: 0.05, beat: 0.11 };
/** うなずく角度（ラジアン）と、ひざより遅れる長さ（拍） */
const NOD = 0.12;
const NOD_LAG = 0.07;
/** 腰を横へ動かす長さ（脚の長さとの比）と、乗っていない足のかかとを浮かす高さ（同じ） */
const SWAY_X = 0.07;
const SWAY_HEEL = 0.022;
/** 上半身が、体重を乗せた側へ傾く角度。頭はさらに遅れて傾く（ラジアン） */
const SWAY_LEAN = 0.04;
const SWAY_HEAD = 0.07;
const HEAD_LAG = 0.22;
/** 腰のひねり（ラジアン） */
const SWAY_TWIST = 0.06;
/** 腕：ふりこのように遅れて振れる角度、ひじをゆるく曲げる角度、手が腰のポーチに入らないよう外へ開く角度（ラジアン） */
const ARM_SWING = 0.07;
const ARM_LAG = 0.3;
const ELBOW = 0.3;
const ARM_OPEN = 0.07;
/** 横にゆったり：腰を横へ動かす長さ・かかとを浮かす高さ（脚の長さとの比）、上半身・頭が傾く角度（ラジアン）、
 * 頭・腕が遅れる長さ（拍）、ひざをゆるめる深さ */
const DRIFT = { x: 0.085, heel: 0.02, lean: 0.065, head: 0.1, headLag: 0.45, arm: 0.08, armLag: 0.7, knee: 0.05, twist: 0.05 };
/**
 * 人の動きから取った乗り方（#17）。出どころは CMU Graphics Lab Motion Capture Database（mocap.cs.cmu.edu。
 * NSF EIA-0196217 の支援で作られた）の被験者 15 の踊りの記録（15_05）。骨の角度と場所を 6 秒ごとに区切り、
 * 周期・振れ幅・位相を測った（脚の長さ = 1、角度はラジアン、位相は 1 往復 = 1）。
 *
 * - twist（108〜114 秒。ツイスト）：1 往復 0.73 秒（2 拍）。腰の向き ±0.47、肩は腰と逆へ（腰との差 0.35、位相は半往復ずれる）、
 *   手は腰から見て前後に ±0.21（左右で逆）、ひじ 1.2、ひざは曲げたまま（0.97）、頭の上下 0.075
 * - swing（117〜123 秒）：1 往復 1.13 秒（2 拍）。腰が横へ 0.10、上半身は腰と逆の側へ 0.17 傾く、頭は起きたまま（胸に対して 0.20 戻す）、
 *   両手はそろって前へ 0.23・上へ 0.15（腰より 1/3 往復遅れる）、ひじの曲げ伸ばし 0.54、1 拍ごとに 0.017 沈む
 * - march（132〜138 秒）：1 往復 1.43 秒（2 歩）。ひざの曲げ ±0.25・足の上げ 0.04（左右で逆）、同じ側の手が前へ 0.3・ひじ 0.35、
 *   腰の向き 0.19、腰が横へ 0.057、1 歩に 2 回沈む
 *
 * NEMU. の体（腕が短い・コートが厚い・頭が大きい）に合わせて、角度は人の 4〜5 割にしてある
 */
const TWIST = { hips: 0.2, chest: 0.15, arm: 0.2, armLag: 0.1, elbow: 0.45, knee: 0.07, head: 0.03 };
const SWING = { x: 0.065, heel: 0.015, lean: 0.07, head: 0.08, arm: 0.16, armLag: 0.66, elbow: 0.25, elbowBase: 0.3, knee: 0.05 };
const MARCH = { x: 0.035, heel: 0.045, knee: 0.06, hips: 0.08, arm: 0.2, elbow: 0.3, lean: 0.02 };
/** 沈んだあと、肩がはずむ角度（ラジアン）と遅れ（拍） */
const SHRUG = 0.05;
const SHRUG_LAG = 0.2;
/** 座っているとき、脚の代わりに背中で揺れる角度（ラジアン） */
const SEATED_BOB = 0.05;
const SEATED_SWAY = 0.06;

export interface GrooveResult {
  /** 腰が下がった量・体が浮いた量（メートル） */
  drop: number;
  rise: number;
  /** 腰を横へ動かす長さ（メートル。プラスで体の左＝画面の右へ）。足は元の場所に残してある */
  shift: number;
  /** 腰を前へ動かす長さ（メートル）。足は元の場所に残してある */
  slide: number;
}

/** 曲に合わせて揺れる動きを、ポーズに足す */
export function poseGroove(pose: Pose, rig: Rig, m: Motion): GrooveResult {
  const out: GrooveResult = { drop: 0, rise: 0, shift: 0, slide: 0 };
  const g = m.groove;
  if (!g) return out;
  const leg = rig.thigh + rig.shin;
  const legs = g.legs;
  const b = g.beat;
  const sink = pulse(b, 0.14, 0.3);
  const nod = pulse(b - NOD_LAG, 0.16, 0.26);
  const bounce = g.bounce;
  // 左右：偶数の拍で体の左の足、奇数の拍で右の足に乗る。乗せかえは拍と拍のあいだ
  const side = Math.cos(Math.PI * b) * g.sway;
  const sideLate = (lag: number) => Math.cos(Math.PI * (b - lag)) * g.sway;
  // 横にゆったり：4 拍で 1 往復。片方の足に乗ったところで少しとどまる
  const drifted = (lag: number) => {
    const c = Math.cos((Math.PI * (b - lag)) / 2);
    return Math.sign(c) * Math.abs(c) ** 0.75 * g.drift;
  };
  const drift = drifted(0);
  // 人の動きから取った乗り方：どれも 2 拍で 1 往復。偶数の拍で体の左、奇数の拍で右
  const turn = Math.cos(Math.PI * b);
  const turnLate = (lag: number) => Math.cos(Math.PI * (b - lag));
  const { twist, swing, march } = g;
  const level = Math.max(g.nod, bounce, g.sway, g.drift * 0.7, twist, swing, march);

  // ひざ（立っているとき）：ふだん少しゆるめて、拍で沈む
  if (legs > 0) {
    const knee = TWIST.knee * twist + SWING.knee * sink * swing + MARCH.knee * sink * march;
    out.drop += bendLegs(pose, rig, ((KNEE.base + KNEE.beat * sink) * bounce + DRIFT.knee * g.drift + knee) * legs, true);
    out.shift = (SWAY_X * side + DRIFT.x * drift + (SWING.x * swing + MARCH.x * march) * turn) * leg * legs;
    // 足踏みは、拍で片方の足に乗りきり、反対の足のかかとがいちばん上がる。乗せかえは拍と拍のあいだ
    const heel = SWAY_HEEL * Math.abs(side) + DRIFT.heel * Math.abs(drift) + (SWING.heel * swing + MARCH.heel * march) * Math.abs(turn);
    out.drop += shiftWeight(pose, rig, out.shift, heel * leg * legs);
  }
  // 座っているとき：背中で沈み、上半身で左右に揺れる
  const seated = 1 - legs;
  addRotation(pose, "spine", SEATED_BOB * sink * bounce * seated, 0, -SEATED_SWAY * (side + 1.4 * drift + 0.8 * swing * turn) * seated);

  // 上半身：体重を乗せた側へ傾き、腰を少しひねる。胸は沈むときに少し前へ
  // swing は、腰を出した側と逆へ上半身が傾く（立っているときだけ）。march は、乗った足の側へ少しだけ
  const lean = SWAY_LEAN * side + DRIFT.lean * drifted(0.15) + (MARCH.lean * march - SWING.lean * swing * legs) * turn;
  // twist：腰が回り、上半身は逆へ回って、顔は前を向いたまま
  const hipTurn = (TWIST.hips * twist + MARCH.hips * march) * turn;
  const chestTurn = -TWIST.chest * twist * turn;
  addRotation(pose, "hips", 0, (SWAY_TWIST * side + DRIFT.twist * drift + hipTurn) * legs, 0);
  addRotation(pose, "spine", 0, -SWAY_TWIST * 0.5 * side + chestTurn * 0.5, -lean * 0.6);
  addRotation(pose, "chest", 0.03 * sink * bounce, chestTurn * 0.5, -lean * 0.4);
  // 頭：ひざより遅れてうなずき、腰より遅れて横へ傾く。鳴り始めには、顔を上げて少し首をかしげる（お？）
  addRotation(
    pose,
    "head",
    NOD * g.nod * (nod - 0.35) - 0.1 * g.notice,
    -(hipTurn * legs + chestTurn) * 0.8 + TWIST.head * twist * turnLate(0.25),
    -SWAY_HEAD * sideLate(HEAD_LAG) - DRIFT.head * drifted(DRIFT.headLag) + 0.09 * g.notice + SWING.head * swing * legs * turnLate(0.1),
  );
  addRotation(pose, "spine", -0.025 * g.notice, 0, 0);
  // 肩：沈んだあとに、少しはずむ
  const shrug = SHRUG * pulse(b - SHRUG_LAG, 0.2, 0.25) * Math.max(bounce, g.nod * 0.5);
  addRotation(pose, "rightShoulder", 0, 0, -shrug);
  addRotation(pose, "leftShoulder", 0, 0, shrug);
  // 腕：上半身が傾いても、重さで下がったまま（肩と上半身の傾きの分を戻す）。ふりこのように遅れて振れ、ひじはゆるく曲げる。
  // 座っているときは、手をふちについたまま（腕は上半身についていくだけ）
  if (legs <= 0) return out;
  const hang = ARM_SWING * sideLate(ARM_LAG) + DRIFT.arm * drifted(DRIFT.armLag);
  // twist：腰が体の左へ回る（左の腰が引ける）とき、左手が前。march：上げた足と同じ側の手が前。swing：両手がそろって、腰より遅れて前へ
  const pump = (1 - turnLate(SWING.armLag)) / 2;
  for (const arm of ["right", "left"] as const) {
    const sign = arm === "right" ? 1 : -1;
    const fore = sign * (TWIST.arm * twist * turnLate(TWIST.armLag) + MARCH.arm * march * turn) + SWING.arm * swing * pump;
    addRotation(pose, `${arm}UpperArm`, -fore, 0, sign * shrug + lean - hang - sign * ARM_OPEN * level);
    const bend = TWIST.elbow * twist + (SWING.elbowBase + SWING.elbow * pump) * swing + MARCH.elbow * march * (0.5 + 0.5 * sign * turn);
    poseArm(pose, arm, 0, 0, ELBOW * level + bend);
  }
  return out;
}

/**
 * 揺れているときの顔。気持ちよさそうに目を細める（relaxed）。expression は VRM の決まった表情、
 * closed は表情のない体が目を閉じる度合い（0〜1）。目を細めていなければ null
 */
export function grooveFace(m: Motion): { expression: string; closed: number } | null {
  const g = m.groove;
  if (!g || g.bliss < 0.5) return null;
  return { expression: "relaxed", closed: 0.6 };
}

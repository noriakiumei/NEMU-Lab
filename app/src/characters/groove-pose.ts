import type { Motion } from "../character";
import { partHips } from "./dance-pose";
import { chance, downAt, risingAt, strike, wander } from "./human-beat";
import { poseArm } from "./idle-pose";
import { curlFingers, type HandGoal, reachHand } from "./arm-reach";
import { reachEase } from "./gesture/play";
import { addRotation, bendLegs, moveFoot, plantFeet, type Pose, type Rig, soleOf } from "./motion";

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
// - 手拍子（clap）・ジャンプ（jump）・両手の人差し指を立てて、縮んでから横へ開く（point）・片腕か片手だけ上下に振る（wave）・
//   体全体で前後と上下に乗る（rock）：手は、場所を決めて持っていく（arm-reach.ts）
// - 覚えた踊り（dance）は、ここではなく dance-pose.ts
// - 足：床についているあいだは滑らせない。腰と足の場所を全部決めてから、脚の角度を 1 度に計算する（standLegs）。
//   ひざの曲げ・横への傾き・腰のひねりを別々に足すと、足が床の上をずれる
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
/**
 * 手拍子：打つところ（体の真ん中からの横）と、そこから開く長さ・高さ・前（arm-reach.ts の長さ）、ひざの深さ。
 * hold は手のひらが触れたままの長さ、top はいちばん開くところ（拍の進み）。開くほうがゆっくりで、打つほうが速い。
 * lead はひじと肩が手より先に動く長さ、lag は手首があとからついてくる長さ（拍）。main は利き手（右）・other は反対の手の、開く大きさ
 */
const CLAP = { shut: 0.08, open: 0.36, up: -0.36, front: 0.7, hold: 0.09, top: 0.6, knee: 0.05, lead: 0.07, lag: 0.03, main: 1.2, other: 0.78 };
/**
 * ジャンプ：1 拍に 1 回跳ぶ。拍の少し前（land）に着いて沈み、拍のあと（leave）に跳ぶ（拍 = 0 からの進み）。
 * height は跳ぶ高さ・tuck は宙で足を引き上げる高さ（脚の長さとの比）、toe は宙でつま先を下げる角度、knee は着いたあとのひざの深さ
 */
const JUMP = { land: 0.18, leave: 0.27, height: 0.15, tuck: 0.05, toe: 0.4, knee: 0.3 };
/**
 * 両手の人差し指：2 拍で 1 回、縮んでから横へ開く。開く側は毎回入れかわる。
 * Eve「心予報」の公式ショートを見て、形とタイミングだけを NEMU. の体に合わせて作った
 */
const POINT = { gather: 0.2, burst: 0.2, knee: 0.2, x: 0.07, heel: 0.03, lean: 0.13, head: 0.1, dip: 0.12 };
/** 手を決めた場所へ動かす乗り方で、ひじが手より先に動く長さと、手首があとからついてくる長さ（拍） */
const ARM_LEAD = 0.07;
const WRIST_LAG = 0.13;
/** 毎回の大きさのずれ（1 に対する割合） */
const UNEVEN = 0.16;
/** 下ろした腕：手首が、ひじより遅れて曲がる角度（ラジアン） */
const WRIST = 0.16;
/** 手を使う乗り方のあいだ、4 拍かけて上体の向きがゆっくり変わる角度（ラジアン） */
const ROAM = 0.05;
/** 片腕・片手：手を上げ下げする高さ（上のとき・下のとき）と、反動で沈むひざの深さ */
const WAVE = { knee: 0.06, lean: 0.035 };
/** 体全体で：腰を前後へ動かす長さ・拍と拍のあいだに背伸びする高さ（脚の長さとの比）、上半身を前後へ倒す角度、沈むひざの深さ */
const ROCK = { slide: 0.06, heel: 0.07, lean: 0.19, head: 0.12, knee: 0.24 };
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

/** 骨盤の真ん中から脚のつけ根までの横の長さ・足もとの真ん中から骨盤までの前後の長さ（メートル） */
export interface HipSize {
  half: number;
  front: number;
}

interface Stance {
  /** 腰を下げる量・横（体の左がプラス）と前へ動かす量（メートル） */
  down: number;
  x: number;
  z: number;
  /** 腰のひねり（ラジアン） */
  yaw: number;
  /** 左右の足のかかとを、つま先を床につけたまま浮かす高さ（メートル） */
  heel: { left: number; right: number };
  /** 両足のかかとを浮かした分だけ、腰も上げる（背伸び）高さ（メートル） */
  tall: number;
  /** 宙にいるあいだ、足を引き上げる高さ（メートル）と、つま先を下げる角度（ラジアン） */
  tuck: number;
  toe: number;
}

/** 腰を動かしても、床についた足が元の場所から動かないよう、両脚の形を決める。腰が下がる量（メートル）を返す */
function standLegs(pose: Pose, rig: Rig, hip: HipSize, s: Stance): number {
  const front = rig.thighFront ?? 0;
  const back = rig.shinBack ?? 0;
  const tall = rig.thigh * Math.cos(front) + rig.shin * Math.cos(back);
  const ahead = rig.thigh * Math.sin(front) - rig.shin * Math.sin(back);
  const longest = (rig.thigh + rig.shin) * 0.9999;
  const sole = soleOf(rig);
  const feet = (["left", "right"] as const).map((side) => {
    // つま先の先を中心に足を回したときの、足首の場所
    const pitch = Math.asin(Math.min(1, s.heel[side] / (sole.toe + sole.heel)));
    return {
      side,
      forward: sole.toe * (1 - Math.cos(pitch)) + sole.ankle * Math.sin(pitch) - s.z,
      up: sole.toe * Math.sin(pitch) - sole.ankle * (1 - Math.cos(pitch)) + s.tuck,
      pitch: pitch + s.toe,
    };
  });
  // 脚が届かないときは、届くまで腰を下げる
  let down = s.down - s.tall;
  for (const f of feet) down = Math.max(down, tall - f.up - Math.sqrt(Math.max(0, longest ** 2 - s.x ** 2 - (ahead + f.forward) ** 2)));
  for (const f of feet) {
    const y = tall - down - f.up;
    // 腰が左へ動いた分、脚の下の端を右へ傾ける。傾けた脚は、その分だけ長く使う
    const tilt = Math.atan2(s.x, y);
    addRotation(pose, `${f.side}UpperLeg`, 0, 0, -tilt);
    addRotation(pose, `${f.side}Foot`, 0, 0, tilt);
    moveFoot(pose, rig, f.side, f.forward, tall - y / Math.cos(tilt), f.pitch);
  }
  addRotation(pose, "hips", 0, s.yaw, 0);
  return down + plantFeet(pose, rig, hip.half, hip.front, 0, s.yaw);
}

/** 動く途中の 1 点（0〜1）を、なめらかにする */
const smooth = (x: number) => {
  const u = Math.min(1, Math.max(0, x));
  return u * u * (3 - 2 * u);
};
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: HandGoal, b: HandGoal, t: number): HandGoal => {
  const three = (p: HandGoal["palm"], q: HandGoal["palm"]) => [mix(p[0], q[0], t), mix(p[1], q[1], t), mix(p[2], q[2], t)] as const;
  return {
    out: mix(a.out, b.out, t),
    up: mix(a.up, b.up, t),
    front: mix(a.front, b.front, t),
    elbow: three(a.elbow, b.elbow),
    palm: three(a.palm, b.palm),
    fingers: three(a.fingers, b.fingers),
  };
};

/** 人差し指：縮んだとき（ほおの前）・開いたとき（高いほうの手・低いほうの手） */
const GATHER: HandGoal = { out: 0.5, up: -0.08, front: 0.72, elbow: [0.5, -1, 0], palm: [-0.2, 0, 1], fingers: [0.1, 1, 0.1] };
const BURST_HIGH: HandGoal = { out: 1.08, up: 0.42, front: 0.3, elbow: [0.6, -1, -0.2], palm: [0, 0, 1], fingers: [0.35, 1, 0.1] };
const BURST_LOW: HandGoal = { out: 1.12, up: 0, front: 0.35, elbow: [0.5, -1, -0.3], palm: [0, 0, 1], fingers: [0.55, 1, 0.1] };
/** 片腕を大きく：上・下。片手だけ：上・下（ひじは体のわきのまま） */
const ARM_UP: HandGoal = { out: 0.95, up: 0.68, front: 0.35, elbow: [1, -0.4, 0], palm: [-0.2, 0, 1], fingers: [0.1, 1, 0.1] };
const ARM_LOW: HandGoal = { out: 0.85, up: 0.12, front: 0.8, elbow: [1, -0.6, 0], palm: [-0.2, -0.7, 0.7], fingers: [0, 0.6, 0.8] };
const HAND_UP: HandGoal = { out: 0.62, up: -0.05, front: 0.55, elbow: [0.5, -1, -0.3], palm: [-0.4, -0.2, 0.9], fingers: [0, 1, 0.2] };
const HAND_LOW: HandGoal = { out: 0.6, up: -0.42, front: 0.72, elbow: [0.5, -1, -0.3], palm: [-0.4, -0.9, 0.2], fingers: [0, 0.2, 1] };
/** 体全体で乗るとき：ひじを曲げて体の前に出した、にぎった手。ジャンプ：ひじを曲げてわきを開いた手 */
const FISTS: HandGoal = { out: 0.55, up: -0.42, front: 0.62, elbow: [0.8, -1, -0.4], palm: [-1, 0, 0], fingers: [-0.1, 0.4, 1] };
const JUMP_ARMS: HandGoal = { out: 0.8, up: -0.3, front: 0.5, elbow: [1, -0.8, -0.3], palm: [-0.7, -0.5, 0.2], fingers: [0.1, 0.6, 1] };

/** 1 拍の中の、跳んでいるところ。air は宙にいる進み（0〜1。床にいるあいだは 0）、sink は着いて沈んでいる度合い */
function jumpAt(b: number): { air: number; sink: number } {
  const u = b + JUMP.land - Math.floor(b + JUMP.land);
  const ground = JUMP.land + JUMP.leave;
  if (u < ground) return { air: 0, sink: Math.sin((Math.PI * u) / ground) ** 2 };
  return { air: (u - ground) / (1 - ground), sink: 0 };
}

/** 人差し指の動き：開いている度合い（0〜1）と、開く側（1 で体の左）。側は、縮みきったところで入れかわる */
function pointAt(b: number): { open: number; side: number } {
  const u = b / 2 - Math.floor(b / 2);
  const shut = 1 - POINT.burst;
  const open = u >= shut ? reachEase((u - shut) / POINT.burst) : 1 - reachEase((u - 0.42) / POINT.gather);
  const turn = Math.floor(b / 2 + POINT.burst + 0.05);
  return { open, side: turn % 2 === 0 ? 1 : -1 };
}

/** a から b への途中。場所は t、ひじは先に動く elbow、手首の向きはあとからついてくる wrist の進みで決める */
const reaching = (a: HandGoal, b: HandGoal, t: number, elbow: number, wrist: number): HandGoal => ({
  ...between(a, b, t),
  elbow: between(a, b, elbow).elbow,
  palm: between(a, b, wrist).palm,
  fingers: between(a, b, wrist).fingers,
});
const moved = (g: HandGoal, out: number, up: number, front: number): HandGoal => ({ ...g, out: g.out + out, up: g.up + up, front: g.front + front });

/** 速い曲ほど、手の動く道を短くする（人の手拍子と同じ。110 BPM で 1） */
const paceOf = (bpm: number) => Math.min(1.1, Math.max(0.8, 1.25 - (0.25 * bpm) / 110));

/** 手拍子の手。mine は体の左の手が 1、右が -1。利き手（右）が大きく動いて、反対の手を打つ */
function clapHand(b: number, mine: 1 | -1, pace: number): HandGoal {
  const main = mine === -1;
  const n = Math.floor(b);
  const u = b - n;
  const size = pace * (main ? CLAP.main : CLAP.other) * (1 + UNEVEN * chance(n, main ? 1 : 2));
  const open = strike(b, CLAP.hold, CLAP.top) * size;
  const late = strike(b - CLAP.lag, CLAP.hold, CLAP.top) * size;
  const early = strike(b + CLAP.lead, CLAP.hold, CLAP.top) * size;
  // 打つ場所は毎回少しずれる（両手いっしょに）。開くときは下を、閉じるときは上を通る
  const x = 0.03 + 0.03 * wander(b, 3);
  return {
    out: CLAP.shut + CLAP.open * open + mine * x,
    up: CLAP.up + 0.03 * wander(b, 4) - 0.05 * Math.sin(2 * Math.PI * u) * open + (main ? 0.05 : -0.05) * open,
    front: CLAP.front + 0.02 * wander(b, 5) - 0.1 * open,
    elbow: [0.55 + 0.45 * early, -1, -0.1 - 0.25 * early],
    palm: [-1, main ? -0.12 : 0.12, 0.05 + 0.4 * late],
    // 両手の指は、そろえずに少しななめに重なる
    fingers: main ? [-0.05 + 0.3 * late, 0.7, 0.75] : [0.05 + 0.25 * late, 0.95, 0.45],
  };
}

/** 片腕・片手を振る手。先にひじが動き、手首が遅れてしなる。上げる道と下ろす道は少し違う */
function waveHand(b: number, big: boolean, pace: number): HandGoal {
  const [top, low] = big ? [ARM_UP, ARM_LOW] : [HAND_UP, HAND_LOW];
  // 2 拍に 1 回、少し大きい。上がりきる高さは毎回違う
  const size = 1 - 0.12 * (1 - Math.cos(Math.PI * (b - 0.5))) + UNEVEN * wander(b - 0.5, 6);
  const at = (t: number) => 1 - (1 - downAt(t)) * size * pace;
  const rising = risingAt(b);
  const hand = moved(reaching(top, low, at(b), at(b + ARM_LEAD), at(b - WRIST_LAG)), 0.05 * rising + 0.04 * wander(b, 8, 2), 0, 0.06 * rising);
  const drag = risingAt(b - 0.06);
  return { ...hand, fingers: [hand.fingers[0] + 0.08 * wander(b, 9), hand.fingers[1] - 0.35 * drag, hand.fingers[2] + 0.2 * drag] };
}

/** 跳ぶときの手。体が上がると少し遅れて浮き、着くと遅れて下がる */
function jumpHand(b: number, mine: 1 | -1): HandGoal {
  const float = (t: number) => (1 + Math.cos(2 * Math.PI * (t - 0.58 - 0.03 * mine))) / 2;
  const size = 1 + UNEVEN * wander(b, mine === 1 ? 10 : 11);
  const t = float(b);
  const drag = Math.sin(2 * Math.PI * (b - 0.58 - 0.06));
  return {
    ...moved(JUMP_ARMS, (0.08 * float(b + ARM_LEAD) + 0.03 * wander(b, 12, 2)) * size, 0.2 * t * size + 0.02 * mine, -0.05 * t),
    elbow: [1, -0.8 + 0.35 * float(b + ARM_LEAD), -0.3],
    fingers: [0.1, 0.55 + 0.35 * drag, 1],
  };
}

/** 体全体で乗るときの、にぎった手。左右で少しずらして、前へ丸く回す */
function rockHand(b: number, mine: 1 | -1, pace: number): HandGoal {
  const at = b - 0.12 - 0.04 * mine;
  // 2 拍に 1 回ずつ、かわりばんこに大きくなる
  const size = pace * (1 + 0.3 * mine * Math.cos(Math.PI * b) + UNEVEN * wander(b, mine === 1 ? 13 : 14));
  const drag = risingAt(at - 0.08);
  return {
    ...moved(FISTS, 0.03 * wander(b, 15, 2), 0.22 * (1 - downAt(at)) * size, 0.07 * risingAt(at) * size),
    elbow: [0.8 + 0.3 * (1 - downAt(at + ARM_LEAD)), -1, -0.4],
    fingers: [-0.1, 0.4 - 0.3 * drag, 1],
  };
}

/** 両手の人差し指。開く側の手が少し先に出る。開いたまま止まらず、拍に合わせて少しはずむ */
function pointHand(b: number, mine: 1 | -1, side: number, sink: number): HandGoal {
  const high = mine === side;
  const at = high ? b : b - 0.05;
  const open = pointAt(at).open;
  const goal = reaching(GATHER, high ? BURST_HIGH : BURST_LOW, open, pointAt(at + ARM_LEAD).open, pointAt(at - 0.08).open);
  // まっすぐではなく、外へふくらんだ道を通る
  const arc = 4 * open * (1 - open);
  const n = Math.floor(b / 2 + POINT.burst + 0.05);
  const uneven = open * chance(n, mine === 1 ? 16 : 17);
  return moved(goal, 0.05 * uneven, 0.05 * arc + 0.06 * uneven - 0.04 * open * sink, 0.12 * arc);
}

/** 曲に合わせて揺れる動きを、ポーズに足す */
export function poseGroove(pose: Pose, rig: Rig, m: Motion, hip: HipSize): GrooveResult {
  const out: GrooveResult = { drop: 0, rise: 0, shift: 0, slide: 0 };
  const g = m.groove;
  if (!g) return out;
  const leg = rig.thigh + rig.shin;
  const legs = g.legs;
  const b = g.beat;
  // 沈む深さ・うなずく大きさは、毎回少しずつ違う
  const sink = pulse(b, 0.14, 0.3) * (1 + UNEVEN * wander(b, 20));
  const nod = pulse(b - NOD_LAG, 0.16, 0.26) * (1 + UNEVEN * wander(b, 21));
  const pace = paceOf(g.bpm);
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
  // 形を決めて動かす乗り方。大きくしすぎると手や足が決めた場所を越えるので、1 まで
  const [clap, jump, point, wave, rock] = [g.clap, g.jump, g.point, g.wave, g.rock].map((k) => Math.min(1, k)) as [number, number, number, number, number];
  const hop = jumpAt(b);
  const finger = pointAt(b);
  /** 人差し指：開いた側へ寄る度合い（-1〜1）と、縮んでいる度合い */
  const burst = finger.open * finger.side * point;
  const gather = (1 - finger.open) * point;
  const level = Math.max(g.nod, bounce, g.sway, g.drift * 0.7, twist, swing, march, clap, jump, point, wave, rock);

  // twist：腰が回り、上半身は逆へ回って、顔は前を向いたまま
  const hipTurn = (TWIST.hips * twist + MARCH.hips * march) * turn;
  const chestTurn = -TWIST.chest * twist * turn;

  // ひざ（立っているとき）：ふだん少しゆるめて、拍で沈む
  if (legs > 0) {
    const knee =
      (KNEE.base + KNEE.beat * sink) * bounce + DRIFT.knee * g.drift + TWIST.knee * twist + SWING.knee * sink * swing + MARCH.knee * sink * march +
      CLAP.knee * sink * clap + JUMP.knee * hop.sink * jump + POINT.knee * gather + WAVE.knee * sink * wave + ROCK.knee * sink * rock;
    const x = (SWAY_X * side + DRIFT.x * drift + (SWING.x * swing + MARCH.x * march) * turn + POINT.x * burst) * leg * legs;
    // 足踏みは、拍で片方の足に乗りきり、反対の足のかかとがいちばん上がる。乗せかえは拍と拍のあいだ
    const free = SWAY_HEEL * Math.abs(side) + DRIFT.heel * Math.abs(drift) + (SWING.heel * swing + MARCH.heel * march) * Math.abs(turn) + POINT.heel * Math.abs(burst);
    const both = ROCK.heel * rock * Math.max(0, 1 - sink);
    // 沈む深さは bendLegs と同じ。上半身を少し前へかがめるのも同じ
    const depth = knee * legs;
    addRotation(pose, "spine", depth * 0.45, 0, 0);
    addRotation(pose, "head", -depth * 0.3, 0, 0);
    const part = partHips(g, leg);
    const flying = high(hop.air) * jump * legs;
    out.shift = x + part.x;
    out.slide = ROCK.slide * leg * rock * turn * legs + part.z;
    out.rise = JUMP.height * leg * flying;
    out.drop = standLegs(pose, rig, hip, {
      down: bendLegs({}, rig, depth, true) + part.down,
      x: out.shift,
      z: out.slide,
      yaw: (SWAY_TWIST * side + DRIFT.twist * drift + hipTurn) * legs + part.yaw,
      heel: { left: ((x < 0 ? free : 0) + both) * leg * legs, right: ((x > 0 ? free : 0) + both) * leg * legs },
      tall: both * leg * legs * 0.6,
      tuck: JUMP.tuck * leg * flying,
      toe: JUMP.toe * flying,
    });
  }
  // 座っているとき：背中で沈み、上半身で左右に揺れる（手はふちについたまま）
  const seated = 1 - legs;
  const seatBob = sink * Math.max(bounce, clap * 0.6, jump, wave * 0.6, rock) + gather;
  addRotation(pose, "spine", SEATED_BOB * seatBob * seated, 0, -SEATED_SWAY * (side + 1.4 * drift + 0.8 * swing * turn + burst) * seated);

  // 上半身：体重を乗せた側へ傾き、腰を少しひねる。胸は沈むときに少し前へ
  // swing は、腰を出した側と逆へ上半身が傾く（立っているときだけ）。march は、乗った足の側へ少しだけ
  // wave は、振っている腕と反対の側へ少しだけ傾いたまま。rock は、腰が前へ出る拍で後ろへ反り、腰を引く拍で前へ倒れる
  const lean =
    SWAY_LEAN * side + DRIFT.lean * drifted(0.15) + (MARCH.lean * march - SWING.lean * swing * legs) * turn + POINT.lean * burst - WAVE.lean * g.waveArm * wave;
  const pitch = -ROCK.lean * rock * turn;
  addRotation(pose, "spine", pitch * 0.6, -SWAY_TWIST * 0.5 * side + chestTurn * 0.5, -lean * 0.6);
  addRotation(pose, "chest", 0.03 * sink * bounce + pitch * 0.4, chestTurn * 0.5, -lean * 0.4);
  // 手を使う乗り方：上体は 4 拍かけてゆっくり向きを変える。手拍子は、開くときに胸も少し開く
  const roam = ROAM * Math.max(clap, jump, wave, rock) * (Math.sin((Math.PI * b) / 2) + 0.5 * wander(b, 22, 4));
  addRotation(pose, "spine", 0, roam, 0);
  addRotation(pose, "head", 0, -roam * 0.5, 0);
  addRotation(pose, "chest", -0.035 * clap * strike(b + CLAP.lead, CLAP.hold, CLAP.top), 0, 0);
  // 頭：ひざより遅れてうなずき、腰より遅れて横へ傾く。鳴り始めには、顔を上げて少し首をかしげる（お？）
  addRotation(
    pose,
    "head",
    NOD * g.nod * (nod - 0.35) - 0.1 * g.notice + POINT.dip * gather - ROCK.head * rock * turnLate(0.12),
    -(hipTurn * legs + chestTurn) * 0.8 + TWIST.head * twist * turnLate(0.25),
    -SWAY_HEAD * sideLate(HEAD_LAG) - DRIFT.head * drifted(DRIFT.headLag) + 0.09 * g.notice + SWING.head * swing * legs * turnLate(0.1) - POINT.head * burst,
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
  /** 下ろした腕の手首の曲がり：ふりこの先のように、腕よりさらに遅れて振れる */
  const flick = 1.6 * ARM_SWING * sideLate(ARM_LAG + 0.2) + DRIFT.arm * drifted(DRIFT.armLag + 0.35);
  // twist：腰が体の左へ回る（左の腰が引ける）とき、左手が前。march：上げた足と同じ側の手が前。swing：両手がそろって、腰より遅れて前へ
  const pump = (lag: number) => (1 - turnLate(SWING.armLag + lag)) / 2;
  for (const arm of ["right", "left"] as const) {
    const sign = arm === "right" ? 1 : -1;
    const mine = arm === "left" ? 1 : -1;
    // 左右の腕は、大きさも時刻も少しずつ違う
    const size = 1 + UNEVEN * wander(b, mine === 1 ? 18 : 19, 2);
    const off = 0.03 * mine;
    const fore = (sign * (TWIST.arm * twist * turnLate(TWIST.armLag + off) + MARCH.arm * march * turnLate(off)) + SWING.arm * swing * pump(off)) * size;
    addRotation(pose, `${arm}UpperArm`, -fore, 0, sign * shrug + lean - hang - sign * ARM_OPEN * level);
    // ひじは上腕より、手首はひじより、あとからついてくる
    const bend = TWIST.elbow * twist * (1 + 0.2 * sign * turnLate(TWIST.armLag + 0.15)) + (SWING.elbowBase + SWING.elbow * pump(0.12 + off)) * swing + MARCH.elbow * march * (0.5 + 0.5 * sign * turnLate(0.1 + off));
    const drag = WRIST * (sign * (twist * turnLate(TWIST.armLag + 0.4) + march * turnLate(0.35)) - swing * turnLate(SWING.armLag + 0.35)) * size;
    poseArm(pose, arm, 0, 0, ELBOW * level + bend, 0, 0, [0, drag, sign * flick]);

    // 手拍子で開くとき、肩も少し後ろへ引く（打つところでは 0 なので、手はずれない）
    const pull = strike(b + CLAP.lead, CLAP.hold, CLAP.top) * clap;
    addRotation(pose, `${arm}Shoulder`, 0, mine * 0.08 * pull, -sign * 0.03 * pull);
    // 腕を上げ下げするときは、肩もいっしょに（少し先に）上がる
    const lift = mine === g.waveArm && g.waveBig ? (1 - downAt(b + ARM_LEAD)) * wave : 0;
    addRotation(pose, `${arm}Shoulder`, 0, 0, -sign * 0.12 * lift);

    reachHand(pose, rig, arm, clapHand(b, mine, pace), smooth(clap));
    reachHand(pose, rig, arm, jumpHand(b, mine), smooth(jump));
    reachHand(pose, rig, arm, rockHand(b, mine, pace), smooth(rock));
    reachHand(pose, rig, arm, pointHand(b, mine, finger.side, pulse(b, 0.14, 0.3)), smooth(point));
    if (mine === g.waveArm) reachHand(pose, rig, arm, waveHand(b, g.waveBig, pace), smooth(wave));
    const fist = Math.max(0.55 * jump, 0.8 * rock);
    // 手拍子・振る手は、力を抜いて指を少し曲げる
    const loose = Math.max(clap * (0.06 + 0.1 * strike(b - 0.05, CLAP.hold, CLAP.top)), mine === g.waveArm ? wave * (0.16 + 0.08 * risingAt(b - 0.2)) : 0);
    curlFingers(pose, arm, Math.max(fist, point, loose), Math.max(fist, loose) * (1 - point));
  }
  return out;
}

/** 曲に乗っている度合い（0〜1）。いちばん強く出ている乗り方で見る */
export function grooveAmount(g: Motion["groove"]): number {
  if (!g) return 0;
  return Math.min(1, Math.max(g.nod, g.bounce, g.sway, g.drift, g.twist, g.swing, g.march, g.clap, g.jump, g.point, g.wave, g.rock, g.dance?.k ?? 0));
}

/** 宙にいる進み（0〜1）から、体の高さ（0〜1） */
const high = (air: number) => 4 * air * (1 - air);

/**
 * 揺れているときの顔。気持ちよさそうに目を細める（relaxed）。expression は VRM の決まった表情、
 * closed は表情のない体が目を閉じる度合い（0〜1）。目を細めていなければ null
 */
export function grooveFace(m: Motion): { expression: string; closed: number } | null {
  const g = m.groove;
  if (!g || g.bliss < 0.5) return null;
  return { expression: "relaxed", closed: 0.6 };
}

import type { Motion } from "../character";
import type { Emotion } from "../messages";
import { partHips } from "./dance-pose";
import { above, chance, downAt, risingAt, strike, wander } from "./human-beat";
import { poseArm } from "./idle-pose";
import { curlFingers, type HandGoal, reachHand } from "./arm-reach";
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
// - 手拍子（clap）・ジャンプ（jump）・体全体で前後と上下に乗る（rock）・
//   体の前で手を重ねて静かに揺れる（lull）：手は、場所を決めて持っていく（arm-reach.ts）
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
const KNEE = { base: 0.05, beat: 0.16 };
/** うなずく角度（ラジアン）と、ひざより遅れる長さ（拍） */
const NOD = 0.12;
const NOD_LAG = 0.07;
/** 腰を横へ動かす長さ（脚の長さとの比）と、乗っていない足のかかとを浮かす高さ（同じ） */
const SWAY_X = 0.085;
const SWAY_HEEL = 0.022;
/** 上半身が、体重を乗せた側へ傾く角度。頭はさらに遅れて傾く（ラジアン） */
const SWAY_LEAN = 0.075;
const SWAY_HEAD = 0.09;
const HEAD_LAG = 0.22;
/** 腰のひねり（ラジアン） */
const SWAY_TWIST = 0.06;
/** 腕：ふりこのように遅れて振れる角度、ひじをゆるく曲げる角度、手が腰のポーチに入らないよう外へ開く角度（ラジアン） */
const ARM_SWING = 0.12;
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
 * lead はひじと肩が手より先に動く長さ、lag は手首があとからついてくる長さ（拍）。main は利き手（右）・other は反対の手の、開く大きさ。
 * 手だけでたたかず、体全体で乗る：2 拍で左右に体重を乗せかえ（x・heel。脚の長さとの比）、打つ拍でひざが沈み（knee）、上半身が乗った側へ傾いて向き（lean・twist）、
 * 頭は遅れて傾く（head）。手も、体の揺れに少し遅れてついてくる（carry）、開くときに少し上がって、打つときに下りる（lift。arm-reach.ts の長さ）
 */
const CLAP = {
  shut: 0.08, open: 0.29, up: -0.38, front: 0.7, hold: 0.09, top: 0.6, lead: 0.07, lag: 0.03, main: 1.2, other: 0.78,
  x: 0.085, heel: 0.035, knee: 0.2, lean: 0.085, twist: 0.12, head: 0.11, headLag: 0.24, carry: 0.07, lift: 0.1,
};
/** 手拍子の進み（整数のところで打つ）。2 拍に 1 回のときは、2 拍め・4 拍めで打つ */
const clapAt = (b: number, every: 1 | 2, on: number) => (every === 2 ? (b - on) / 2 : b);
/**
 * ジャンプ：1 拍に 1 回跳ぶ。拍の少し前（land）に着いて沈み、拍のあと（leave）に跳ぶ（拍 = 0 からの進み）。
 * height は跳ぶ高さ・tuck は宙で足を引き上げる高さ（脚の長さとの比）、toe は宙でつま先を下げる角度、knee は着いたあとのひざの深さ
 */
const JUMP = { land: 0.18, leave: 0.27, height: 0.15, tuck: 0.05, toe: 0.4, knee: 0.3 };
/** 静かに揺れる：体の前で手を重ね、少しうつむいて、ゆっくり左右へ。頭は遅れて傾く */
const LULL = { x: 0.06, heel: 0.012, lean: 0.055, head: 0.11, headLag: 0.1, bow: 0.1, knee: 0.03, twist: 0.03 };
/**
 * 指を鳴らす：2 拍め・4 拍めで、腰の横の両手の指を鳴らす。鳴らす前に手首を軽く持ち上げ、鳴らす拍で落とす。
 * 体は 2 拍で左右に乗せかえ、鳴らす拍でひざが沈む。lift・open は手を持ち上げる高さと開く長さ（arm-reach.ts の長さ）
 */
const SNAP = { x: 0.07, heel: 0.03, lean: 0.06, twist: 0.1, head: 0.07, knee: 0.17, lift: 0.24, open: 0.08, hold: 0.12, top: 0.72 };
/** 腰に手を当てて：片方の足に体重を乗せたまま、上体を少し後ろへ引いて深くうなずき、空いた足のかかとで拍を取る。every 拍ごとに、乗せる足を替える */
const AKIMBO = { x: 0.06, lean: 0.05, back: 0.1, knee: 0.17, tap: 0.055, twist: 0.06, head: 0.07, every: 8 };
/** 片手を胸に当てて：ゆっくり大きく左右へ。顔は少し上げる（up）。breath は、いちばん寄ったところで胸が開く角度 */
const HEART = { x: 0.085, heel: 0.022, lean: 0.075, head: 0.08, up: 0.1, knee: 0.05, breath: 0.05 };
/** 手を決めた場所へ動かす乗り方で、ひじが手より先に動く長さと、手首があとからついてくる長さ（拍） */
const ARM_LEAD = 0.07;
const WRIST_LAG = 0.13;
/** 手拍子・指を鳴らす場所が横へずれたとき、上体がそちらを向く角度（ラジアン。ずれ 1 あたり） */
const PLACE_TURN = 0.45;
/** かかとが床から離れはじめるところを、なめらかにする幅（脚の長さとの比） */
const HEEL_EASE = 0.012;
/** 脚が伸びきる手前で、腰をゆるめて下げはじめる長さ（脚の長さとの比） */
const REACH_EASE = 0.02;
/** 毎回の大きさのずれ（1 に対する割合） */
const UNEVEN = 0.16;
/** 下ろした腕：手首が、ひじより遅れて曲がる角度（ラジアン） */
const WRIST = 0.16;
/** 手を使う乗り方のあいだ、4 拍かけて上体の向きがゆっくり変わる角度（ラジアン） */
const ROAM = 0.05;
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
  /** 曲に乗っている度合い（0〜1） */
  k: number;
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
  // 届くぎりぎりの手前から、なめらかに下げはじめる（伸びきってから急に下げると、ひざがカクッとなる）
  for (const f of feet) {
    const least = tall - f.up - Math.sqrt(Math.max(0, longest ** 2 - s.x ** 2 - (ahead + f.forward) ** 2));
    const soft = (rig.thigh + rig.shin) * REACH_EASE * s.k;
    const over = Math.max(0, soft - Math.abs(down - least));
    down = Math.max(down, least) + (soft > 0 ? (over * over) / (4 * soft) : 0);
  }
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

/** 静かに揺れるとき：おなかの下で重ねた手 */
const FOLDED: HandGoal = { out: 0.2, up: -0.76, front: 0.5, elbow: [1, -0.4, -0.5], palm: [0, 0.2, -1], fingers: [-0.55, -0.85, 0] };
const moved = (g: HandGoal, out: number, up: number, front: number): HandGoal => ({ ...g, out: g.out + out, up: g.up + up, front: g.front + front });

/** 速い曲ほど、手の動く道を短くする（人の手拍子と同じ。110 BPM で 1） */
const paceOf = (bpm: number) => Math.min(1.1, Math.max(0.8, 1.25 - (0.25 * bpm) / 110));

/** 手拍子の手。mine は体の左の手が 1、右が -1。利き手（右）が大きく動いて、反対の手を打つ */
function clapHand(b: number, mine: 1 | -1, pace: number, carry: number): HandGoal {
  const main = mine === -1;
  const n = Math.floor(b);
  const u = b - n;
  // 大きさは打つたびに変わる。替わるのは手が合わさっているとき（先に動くひじ・遅れる手首も、それぞれの進みで決める）
  const opened = (t: number) => strike(t, CLAP.hold, CLAP.top) * pace * (main ? CLAP.main : CLAP.other) * (1 + UNEVEN * chance(Math.floor(t), main ? 1 : 2));
  const open = opened(b);
  const late = opened(b - CLAP.lag);
  const early = opened(b + CLAP.lead);
  // 打つ場所は毎回少しずれる（両手いっしょに）。開くときは下を、閉じるときは上を通る
  const x = 0.03 + 0.03 * wander(b, 3) + carry;
  return {
    out: CLAP.shut + CLAP.open * open + mine * x,
    up: CLAP.up + CLAP.lift * open + 0.03 * wander(b, 4) - 0.05 * Math.sin(2 * Math.PI * u) * open + (main ? 0.05 : -0.05) * open,
    front: CLAP.front + 0.02 * wander(b, 5) - 0.1 * open,
    elbow: [0.55 + 0.45 * early, -1, -0.1 - 0.25 * early],
    palm: [-1, main ? -0.12 : 0.12, 0.05 + 0.4 * late],
    // 両手の指は、そろえずに少しななめに重なる
    fingers: main ? [-0.05 + 0.3 * late, 0.7, 0.75] : [0.05 + 0.25 * late, 0.95, 0.45],
  };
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

/** 体の前で重ねた手。右の手が上で、息をするように少し上下する */
function foldedHand(b: number, mine: 1 | -1, side: number): HandGoal {
  const over = mine === -1;
  return {
    ...moved(FOLDED, mine * 0.05 * side, (over ? 0.04 : -0.03) + 0.015 * Math.sin((Math.PI * b) / 4), over ? 0.05 : 0),
    fingers: [-0.55, -0.85 - 0.1 * side * mine, 0],
  };
}

const SNAPPING: HandGoal = { out: 0.74, up: -0.52, front: 0.5, elbow: [0.8, -1, -0.5], palm: [-0.9, 0.3, 0.1], fingers: [-0.1, 0.35, 1] };
const ON_HIPS: HandGoal = { out: 0.6, up: -0.66, front: 0.16, elbow: [1, 0, -0.35], palm: [-0.9, -0.3, -0.3], fingers: [-0.55, -0.25, 0.9] };
const ON_HEART: HandGoal = { out: 0.02, up: -0.24, front: 0.46, elbow: [1, -0.8, 0], palm: [0, 0, -1], fingers: [-1, 0.25, 0] };

/** 指を鳴らす手。鳴らすところ（偶数番めの拍）で手首が落ちる。右の手のほうが大きい */
function snapHand(b: number, mine: 1 | -1, grow: number): HandGoal {
  const at = (b - 1) / 2 - 0.012 * mine;
  const lifted = (t: number) => strike(t, SNAP.hold, SNAP.top) * grow * (mine === -1 ? 1.1 : 0.8) * (1 + UNEVEN * chance(Math.floor(t), mine === 1 ? 31 : 32));
  const up = lifted(at);
  const early = lifted(at + 0.03);
  const late = lifted(at - 0.03);
  return {
    ...moved(SNAPPING, SNAP.open * up + 0.03 * wander(b, 33, 2), SNAP.lift * up, -0.05 * up),
    elbow: [0.8 + 0.3 * early, -1, -0.5],
    fingers: [-0.1, 0.1 + 0.7 * late, 1],
  };
}

/** 腰に当てた手。体が沈むのに、少しだけついていく */
function hipHand(b: number, mine: 1 | -1, leaning: number): HandGoal {
  const dip = pulse(b - 0.12, 0.2, 0.3);
  const goal = moved(ON_HIPS, 0.02 * wander(b, mine === 1 ? 34 : 35, 4) - 0.02 * mine * leaning, 0.03 * dip + 0.04 * mine * leaning, 0.03 * mine * leaning);
  return { ...goal, fingers: [-0.55, -0.25 - 0.15 * dip + 0.08 * mine * leaning, 0.9] };
}

/** 胸に当てた手。息をするように、ゆっくり少しだけ動く */
const heartHand = (b: number, side: number): HandGoal => ({
  ...moved(ON_HEART, 0.015 * wander(b, 36, 4) - 0.02 * side, 0.02 * Math.sin((Math.PI * b) / 4), 0),
  fingers: [-1, 0.25 + 0.12 * side, 0],
});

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
  // 静かなところでは小さく、サビでは大きく
  const swayed = g.sway * (0.8 + 0.5 * g.big);
  const side = Math.cos(Math.PI * b) * swayed;
  const sideLate = (lag: number) => Math.cos(Math.PI * (b - lag)) * swayed;
  // 横にゆったり：4 拍で 1 往復。片方の足に乗ったところで少しとどまる
  const drifted = (lag: number) => {
    const c = Math.cos((Math.PI * (b - lag)) / 2);
    return (c + 0.3 * c * (1 - c * c)) * g.drift;
  };
  const drift = drifted(0);
  // 人の動きから取った乗り方：どれも 2 拍で 1 往復。偶数の拍で体の左、奇数の拍で右
  const turn = Math.cos(Math.PI * b);
  const turnLate = (lag: number) => Math.cos(Math.PI * (b - lag));
  const { twist, swing, march } = g;
  // 形を決めて動かす乗り方。大きくしすぎると手や足が決めた場所を越えるので、1 まで
  const [clap, jump, rock, lull] = [g.clap, g.jump, g.rock, g.lull].map((k) => Math.min(1, k)) as [number, number, number, number];
  const [snap, akimbo, heart] = [g.snap, g.akimbo, g.heart].map((k) => Math.min(1, k)) as [number, number, number];
  /** 手を使う乗り方に付いている体の動きの大きさ */
  const body = g.own * g.grow;
  const [lullBody, snapBody, akimboBody, heartBody] = [lull * body, snap * body, akimbo * body, heart * body] as const;
  const rockBody = rock * g.grow;
  /** 静かに揺れる：long 拍で 1 往復（lag は往復に対する遅れ） */
  const slow = (lag: number) => Math.cos((2 * Math.PI * b) / g.long - 2 * Math.PI * lag);
  /** 片方に寄ったところで少しとどまる、ゆっくりの揺れ */
  const held = (lag: number) => {
    const c = slow(lag);
    return c + 0.2 * c * (1 - c * c);
  };
  /** 指を鳴らすところで沈む度合い（2 拍に 1 回） */
  const snapSink = pulse((b - 1) / 2, 0.12, 0.2);
  /** 腰に手を当てて：体重を乗せている側（1 で体の左）。every 拍ごとの替わり目に、2 拍かけて乗せかえる */
  const leaning = (lag: number) => {
    const u = (b - lag) / AKIMBO.every;
    const n = Math.floor(u);
    const from = n % 2 === 0 ? -1 : 1;
    return from * (2 * smooth((u - n) * (AKIMBO.every / 2)) - 1);
  };
  /** 手拍子：体で乗る大きさ・手拍子の進み・手が開いている度合い（ひじと胸の分、少し先） */
  const clapBody = clap * body * (0.75 + 0.35 * g.big);
  const clapNow = clapAt(b, g.clapEvery, g.clapOn);
  const clapOpen = strike(clapNow + CLAP.lead / g.clapEvery, CLAP.hold, CLAP.top) * clap;
  const hop = jumpAt(b);
  const level = Math.max(g.nod, bounce, g.sway, g.drift * 0.7, twist, swing, march, clap, jump, rock, lull, snap, akimbo, heart);

  // twist：腰が回り、上半身は逆へ回って、顔は前を向いたまま
  const hipTurn = (TWIST.hips * twist + MARCH.hips * march) * turn;
  const chestTurn = -TWIST.chest * twist * turn;

  // ひざ（立っているとき）：ふだん少しゆるめて、拍で沈む
  if (legs > 0) {
    const knee =
      (KNEE.base + KNEE.beat * sink) * bounce + DRIFT.knee * g.drift + TWIST.knee * twist + SWING.knee * sink * swing + MARCH.knee * sink * march +
      (KNEE.base + CLAP.knee * sink) * clapBody + JUMP.knee * hop.sink * jump + ROCK.knee * sink * rockBody + LULL.knee * lullBody +
      (KNEE.base + SNAP.knee * snapSink) * snapBody + (KNEE.base + AKIMBO.knee * sink) * akimboBody + HEART.knee * heartBody;
    const x = (SWAY_X * side + DRIFT.x * drift + (SWING.x * swing + MARCH.x * march + CLAP.x * clapBody + SNAP.x * snapBody) * turn + LULL.x * lullBody * slow(0) + HEART.x * heartBody * held(0) + AKIMBO.x * akimboBody * leaning(0)) * leg * legs;
    // 足踏みは、拍で片方の足に乗りきり、反対の足のかかとがいちばん上がる。乗せかえは拍と拍のあいだ
    // 符号が、浮かす側（プラスで体の右のかかと）。乗り方が混ざっているときに、浮かす側が急に替わらないよう、符号を付けたまま足す
    const free =
      SWAY_HEEL * side + DRIFT.heel * drift + (SWING.heel * swing + MARCH.heel * march + CLAP.heel * clapBody + SNAP.heel * snapBody) * turn + (LULL.heel * lullBody + HEART.heel * heartBody) * slow(0) +
      AKIMBO.tap * akimboBody * Math.max(0, 1 - sink) * smooth(Math.abs(leaning(0)) * 1.5 - 0.5) * Math.sign(leaning(0));
    const both = ROCK.heel * rockBody * Math.max(0, 1 - sink);
    // 沈む深さは bendLegs と同じ。上半身を少し前へかがめるのも同じ
    const depth = knee * legs;
    addRotation(pose, "spine", depth * 0.45, 0, 0);
    addRotation(pose, "head", -depth * 0.3, 0, 0);
    const part = partHips(g, leg);
    const flying = high(hop.air) * jump * legs;
    // 足を引くのは、床を離れてからゆっくり（離れたとたんに引くと、ひざがカクッとなる）
    const tucked = Math.sin(Math.PI * hop.air) ** 2 * jump * legs;
    out.shift = x + part.x;
    out.slide = ROCK.slide * leg * rock * turn * legs + part.z;
    out.rise = JUMP.height * leg * flying * g.grow;
    out.drop = standLegs(pose, rig, hip, {
      down: bendLegs({}, rig, depth, true) + part.down,
      x: out.shift,
      z: out.slide,
      yaw: (SWAY_TWIST * side + DRIFT.twist * drift + LULL.twist * lullBody * slow(0) + AKIMBO.twist * akimboBody * leaning(0) + hipTurn) * legs + part.yaw,
      heel: { left: (above(-free, HEEL_EASE) + both) * leg * legs, right: (above(free, HEEL_EASE) + both) * leg * legs },
      tall: both * leg * legs * 0.6,
      tuck: JUMP.tuck * leg * tucked,
      toe: JUMP.toe * tucked,
      k: Math.min(1, level) * legs,
    });
  }
  // 座っているとき：背中で沈み、上半身で左右に揺れる（手はふちについたまま）
  const seated = 1 - legs;
  const seatBob = sink * Math.max(bounce, clap * 0.6, jump, rock, akimbo);
  addRotation(pose, "spine", SEATED_BOB * seatBob * seated, 0, -SEATED_SWAY * (side + 1.4 * drift + 0.8 * (swing + clapBody + snap) * turn + 1.2 * (lull + heart) * slow(0)) * seated);

  // 上半身：体重を乗せた側へ傾き、腰を少しひねる。胸は沈むときに少し前へ
  // swing は、腰を出した側と逆へ上半身が傾く（立っているときだけ）。march は、乗った足の側へ少しだけ
  // rock は、腰が前へ出る拍で後ろへ反り、腰を引く拍で前へ倒れる
  const lean =
    SWAY_LEAN * side + DRIFT.lean * drifted(0.15) + (MARCH.lean * march - SWING.lean * swing * legs) * turn + CLAP.lean * clapBody * turnLate(0.08) + LULL.lean * lullBody * slow(0.03) +
    SNAP.lean * snapBody * turnLate(0.08) + HEART.lean * heartBody * held(0.03) - AKIMBO.lean * akimboBody * leaning(0.3);
  const pitch = -ROCK.lean * rockBody * turn + 0.03 * lull - AKIMBO.back * akimboBody * (1 - 0.6 * sink) - HEART.breath * heartBody * slow(0.05) ** 2;
  const clapTurn = (CLAP.twist * clapBody + SNAP.twist * snapBody) * turnLate(0.12);
  addRotation(pose, "spine", pitch * 0.6, clapTurn - SWAY_TWIST * 0.5 * side + chestTurn * 0.5, -lean * 0.6);
  addRotation(pose, "chest", 0.03 * sink * (bounce + clapBody) + pitch * 0.4, chestTurn * 0.5, -lean * 0.4);
  // 手を使う乗り方：上体は 4 拍かけてゆっくり向きを変える。手拍子は、開くときに胸も少し開く
  const roam = ROAM * Math.max(clap, jump, rock, snap, akimbo) * (Math.sin((Math.PI * b) / 2) + 0.5 * wander(b, 22, 4));
  addRotation(pose, "spine", 0, roam, 0);
  addRotation(pose, "head", 0, -roam * 0.5, 0);
  addRotation(pose, "chest", -0.05 * clapOpen, 0, 0);
  // 手を横へずらしたら、上体もそちらを向く
  addRotation(pose, "spine", 0, PLACE_TURN * g.place.x * Math.max(clap, snap), 0);
  // 頭：ひざより遅れてうなずき、腰より遅れて横へ傾く。鳴り始めには、顔を上げて少し首をかしげる（お？）
  addRotation(
    pose,
    "head",
    NOD * g.nod * (nod - 0.35) - 0.1 * g.notice - ROCK.head * rockBody * turnLate(0.12) + LULL.bow * lullBody - HEART.up * heartBody + AKIMBO.back * 0.7 * akimboBody,
    -(hipTurn * legs + chestTurn + clapTurn * 0.6) * 0.8 + TWIST.head * twist * turnLate(0.25),
    -SWAY_HEAD * sideLate(HEAD_LAG) - DRIFT.head * drifted(DRIFT.headLag) + 0.09 * g.notice + SWING.head * swing * legs * turnLate(0.1) - CLAP.head * clapBody * turnLate(CLAP.headLag) - LULL.head * lullBody * slow(LULL.headLag) -
      SNAP.head * snapBody * turnLate(0.24) - HEART.head * heartBody * slow(0.09) + AKIMBO.head * akimboBody * leaning(0.8),
  );
  addRotation(pose, "spine", -0.025 * g.notice, 0, 0);
  // 肩：沈んだあとに、少しはずむ
  const shrug = SHRUG * pulse(b - SHRUG_LAG, 0.2, 0.25) * Math.max(bounce, g.nod * 0.5, clapBody * 0.8);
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
    addRotation(pose, `${arm}Shoulder`, 0, mine * 0.08 * clapOpen, -sign * 0.03 * clapOpen);

    // 横や下へずらすときは体に近づける（手が届かなくなるので）
    const placed = (goal: HandGoal) => moved(goal, mine * g.place.x, g.place.up, -0.8 * Math.abs(g.place.x) - 0.5 * Math.max(0, -g.place.up));
    // 片手ずつ別のことをするとき：右手で指を鳴らし、左手は腰
    const snapping = snap * (mine === 1 ? 1 - g.split : 1);
    const resting = akimbo * (mine === 1 ? 1 : 1 - g.split);
    // 手拍子と組み合わせるときは、跳ぶ・前後に乗るほうの手は使わない
    const free = 1 - smooth(clap);
    reachHand(pose, rig, arm, placed(clapHand(clapNow, mine, pace * g.grow * (0.92 + 0.16 * g.big), CLAP.carry * clapBody * turnLate(0.16))), smooth(clap));
    reachHand(pose, rig, arm, jumpHand(b, mine), smooth(jump) * free);
    reachHand(pose, rig, arm, rockHand(b, mine, pace), smooth(rock) * free);
    reachHand(pose, rig, arm, foldedHand(b, mine, slow(0.05)), smooth(lull));
    reachHand(pose, rig, arm, placed(snapHand(b, mine, g.grow)), smooth(snapping));
    reachHand(pose, rig, arm, hipHand(b, mine, leaning(0.2)), smooth(resting));
    if (mine === -1) reachHand(pose, rig, arm, heartHand(b, held(0.1)), smooth(heart));
    const fist = Math.max(0.55 * jump * free, 0.8 * rock * free, (0.35 + 0.35 * pulse((b - 1) / 2, 0.02, 0.15)) * snapping, 0.4 * resting);
    // 手拍子の手は、力を抜いて指を少し曲げる
    const loose = clap * (0.06 + 0.1 * strike(clapNow - 0.05 / g.clapEvery, CLAP.hold, CLAP.top)) + 0.12 * lull;
    curlFingers(pose, arm, Math.max(fist, loose));
  }
  return out;
}

/** 曲に乗っている度合い（0〜1）。いちばん強く出ている乗り方で見る */
export function grooveAmount(g: Motion["groove"]): number {
  if (!g) return 0;
  return Math.min(1, Math.max(g.nod, g.bounce, g.sway, g.drift, g.twist, g.swing, g.march, g.clap, g.jump, g.rock, g.lull, g.snap, g.akimbo, g.heart, g.dance?.k ?? 0));
}

/** 宙にいる進み（0〜1）から、体の高さ（0〜1） */
const high = (air: number) => 4 * air * (1 - air);

/** 乗っているときの顔（どの顔かは actor/groove.ts が決める）。closed は、目を細める表情のない体が目を閉じる度合い（0〜1）。決まった顔がなければ null */
export function grooveFace(m: Motion): { expression: string; fallback: Emotion | null; closed: number } | null {
  const expression = m.groove?.face;
  if (!expression) return null;
  return { expression, fallback: expression === "laugh" || expression === "squeeze" ? "happy" : null, closed: expression === "relaxed" ? 0.6 : 0 };
}

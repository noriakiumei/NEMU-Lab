import * as THREE from "three";
import type { Motion } from "../character";
import { gestureState, idleWeight } from "./idle-pose";
import { poseMocapSwing } from "./swing-mocap";
import { addRotation, type BoneName, type Pose, type Rig, squatLegs } from "./motion";

// 人型が、ふちに腰かける（`sit`）ときの骨の角度。いつ座る・立つかはアプリ（actor/sit.ts）が決め、ここは形だけを決める。
// 骨の決まりは motion.ts（脚は x をマイナスに回すと前へ上がり、ひざはプラスで後ろへ曲がる。足は x をプラスでつま先が下がる。
// 腕は x をプラスに回すと後ろへ振れる。背骨は x をプラスで前にかがむ。頭は x をプラスでうつむく）。

/**
 * 腰かけた脚の形（ラジアン）。thigh：ももを前へ上げる角度（π/2 で水平。少し下げて、ひざがお尻より少し低い）。
 * knee：ひざを曲げる角度（thigh と同じで、すねが真下に下がる）。foot：力を抜いて、つま先が少し下がる
 */
const SEAT = { thigh: 1.42, knee: 1.5, foot: 0.4 };
/** 腰かけて、座る前に向いていた側へ斜めに向く角度（ラジアン）。正面のままだと、脚を前後に振っても見えない。顔は使う人のほうへ戻す */
export const SIT_YAW = 0.42;
/** お尻の下の厚み（メートル）。脚のつけ根の骨からこれだけ下が、ふちにのる */
export const SEAT_PAD = 0.07;

/**
 * 腰かけたとき、ふちの前の面（ウィンドウ・タスクバーの手前の面）が、腰の真ん中からどれだけ手前にあるか（メートル）。
 * 太ももはふちの上でほぼ水平に前へ出て、画面のまん中のほうへ斜めに向く（SIT_YAW）。その中ほどまでが台にのる
 */
export function seatDepthOf(rig: Rig): number {
  return rig.thigh * 0.5 * Math.cos(SIT_YAW);
}
/** 座る・立つ途中の、しゃがんで足をふちの上にのせた形（actor の しゃがむ と同じ深さ） */
const TUCK = { thigh: 2.1, shin: 0.55 };
/** 腰かけて、ふちに手をつく：腕を後ろへ引く角度、体から開く角度（マイナスで開く）、ひじ、手首を上へ反らす角度 */
const HANDS = { back: 0.38, open: -0.08, elbow: 0.12, wrist: 0.9 };
/** 腰かけているとき、背中を少し丸める・頭を起こす角度 */
const SLOUCH = { spine: 0.07, chest: 0.04, head: -0.08 };
/**
 * 足ぶらぶら（swing）：1 往復の長さ（秒）、すねを振る角度、足首が遅れてついてくる角度と遅れ（ラジアン）。
 * じっと座っているあいだも、ゆっくり小さく振る（DANGLE）
 */
const SWING = { time: 1.25, shin: 0.5, thigh: 0.07, foot: 0.32, lag: 1.1 };
const DANGLE = { time: 3.4, shin: 0.07, foot: 0.05 };
/**
 * 後ろに手をついてぶらぶら（sitSwingBack）の脚と体のゆれ。足ぶらぶら（swing）とは別の動きで、人が座って足をぶらぶらさせるところを撮った動き
 * （2026年12月10日の「座ってぶらぶら_真ん中_後ろ_真ん中_後ろ」。QuickMagic）から測った値で、骨を回す。
 * - time：1 往復の長さ（秒。撮った動きは 1.13〜1.20 秒）
 * - shin：すねを振る角度（±0.55〜0.60）。thigh：もも（ほとんど動かない）
 * - foot・lag：足首の角度と遅れ。すねとほぼ逆向きで、すねが前へ上がると、つま先は少し下へ垂れる（±0.07〜0.13）
 * - offset：左右は逆向きに振るが、ぴったり半周ずれず、右が 16° ほど遅れる
 * - vary：振れ幅は、1 往復ごとに少しずつ変わる
 * - sway・head：脚の振りに合わせて、体が左右にかたむく角度（±0.04）と、頭が逆へかたむく角度（±0.02）
 * - look：首がゆっくり左右を向く角度
 */
const SIT_SWING = { time: 1.17, shin: 0.57, thigh: 0.02, foot: 0.1, lag: 0.15, offset: 0.28, vary: 0.15, sway: 0.035, head: 0.022, look: 0.1 };
/**
 * 後ろに手をついてぶらぶら（sitSwingBack。長さは idle.ts の TIMES）：足をぶらぶらさせたまま、4.3〜5.0 秒で後ろへ手をついて体を倒し、10.3〜11.1 秒で戻る
 * （撮った動きは、体を後ろへ 18° ほど倒し、手を腰の 20 cm ほど後ろについて、ひじを伸ばしていた。顔は前を向いたまま）。
 * NEMU. は腕が短い（肩から手首まで 31 cm、肩はふちから 40 cm ほど上）ので、腕をほぼまっすぐ下へ伸ばし、指先をふちにつける。
 * 手は腰の 15〜18 cm 後ろ（モーション検証で測った値）。
 * - spine・chest：背中を後ろへ倒す角度（合わせて、体が 17° ほど後ろへ倒れる）。head：顔を前へ戻す角度
 * - arm：腕を後ろへ振る角度。open：腕を体へ寄せる角度（ふだんは手を体から離してついているので、寄せて手を下げる）
 * - elbow：ひじを伸ばす角度（ふだんの曲げを消して、少しだけ残す）。wrist：手首の反らしを戻す角度（指先をふちへ下ろす）
 */
const LEAN_BACK = { start: 4.3, lean: 0.7, back: 10.3, rise: 0.8, spine: -0.26, chest: -0.14, head: 0.32, arm: 0.18, open: 0.08, elbow: -0.2, wrist: -0.3 };

/** 後ろに手をついてぶらぶら（sitSwingBack）の重み（0〜1）と、後ろへ手をついて体を倒している度合い（0〜1） */
function sitSwing(m: Motion): { a: number; back: number; t: number } {
  const i = m.idle;
  if (!m.sit || i?.act !== "sitSwingBack") return { a: 0, back: 0, t: 0 };
  const a = idleWeight(m);
  const ease = (u: number) => {
    const c = Math.min(1, Math.max(0, u));
    return c * c * (3 - 2 * c);
  };
  const back = ease((i.t - LEAN_BACK.start) / LEAN_BACK.lean) * (1 - ease((i.t - LEAN_BACK.back) / LEAN_BACK.rise)) * a;
  return { a, back, t: i.t };
}

const LEGS: BoneName[] = ["leftUpperLeg", "leftLowerLeg", "leftFoot", "rightUpperLeg", "rightLowerLeg", "rightFoot"];

/** 座っているあいだ、腕を使う待機の動き（ふちから手を離す） */
const ARM_ACTS = new Set(["look", "yawn", "stretch", "scratch", "phone", "doze", "startle", "fingerPlay", "handsBack", "kneeHug"]);

export interface SitResult {
  /** 足をふちに置いて腰を落とすあいだ、腰を後ろへ引く量（メートル） */
  back: number;
  /** 体が下がる量（メートル）。脚で決まる分と置きかえる（ほかの動きの drop に、腰かけている度合いで混ぜる） */
  drop: number;
  /** 腰かけている度合い（0〜1）。ほかの動きの、脚で決まる分（rise・shift）を、この分だけ消す */
  k: number;
  /** 顔を使う人のほうへ戻すのに、胸と頭を回した角度（ラジアン。体の向きに足した分）。目線を向けるときに差し引く */
  turn: number;
}

/**
 * 腰かける形を、ポーズに足す。ほかの動き（待機・撫でられる）を全部足したあとに呼ぶ：
 * 脚は、ほかの動きで決まった形から、腰かけた形へ k の度合いで置きかえる（上半身の動きは、そのまま残す）。
 * seatHeight は、立っているときの足もとから、お尻をのせる高さまで（メートル）
 */
export function poseSit(pose: Pose, rig: Rig, m: Motion, seatHeight: number, before: number, mocap = false): SitResult | null {
  const s = m.sit;
  // 立ちきる前の小さな伸び上がり（settle）は、脚が立った形に戻ったあとも続く
  if (!s || s.k <= 0 && s.tuck <= 0 && s.settle === 0 && s.lean <= 0 && s.hands <= 0) return null;
  // 腰かけた脚・しゃがんだ脚の形を、別に作ってから混ぜる
  const seat: Pose = {};
  for (const side of ["left", "right"] as const) {
    addRotation(seat, `${side}UpperLeg`, -SEAT.thigh, 0, 0);
    addRotation(seat, `${side}LowerLeg`, SEAT.knee, 0, 0);
    addRotation(seat, `${side}Foot`, SEAT.foot, 0, 0);
  }
  swingLegs(seat, m, mocap);
  // 片膝を抱える：片足を、手の届くところへ引き上げる
  const act = m.idle?.act;
  if (act === "kneeHug") {
    const side = m.idle!.side > 0 ? "right" : "left";
    const up = gestureState(m)?.second ?? 0;
    addRotation(seat, `${side}UpperLeg`, -0.95 * up, 0, 0);
    addRotation(seat, `${side}LowerLeg`, 0.75 * up, 0, 0);
    addRotation(seat, `${side}Foot`, -0.3 * up, 0, 0);
  }
  const tuck: Pose = {};
  const squat = squatLegs(tuck, rig, TUCK.thigh, TUCK.shin);
  // 大きいほうを取ると、入れかわるところで腰の動きが折れる
  const tuckIn = Math.min(1, Math.max(0, s.tuck));
  const k = s.k + tuckIn - s.k * tuckIn;
  for (const bone of LEGS) {
    const now = pose[bone] ?? (pose[bone] = new THREE.Vector3());
    const a = seat[bone]!;
    const b = tuck[bone]!;
    // 腰かけた形としゃがんだ形を tuck で混ぜ、いまの形からそこへ k だけ近づける
    now.x += (a.x + (b.x - a.x) * s.tuck - now.x) * k;
    now.y += (a.y + (b.y - a.y) * s.tuck - now.y) * k;
    now.z += (a.z + (b.z - a.z) * s.tuck - now.z) * k;
  }
  // 腰が下がる量：腰かけた（お尻がふちにのる）としゃがんだ（足がふちにのる）を混ぜる
  const drop = (seatHeight + (squat.drop - seatHeight) * s.tuck) * s.k + squat.drop * s.tuck * (1 - s.k);
  // 太ももとすねが傾いて足首が前に出る分、腰を後ろへ引く。ふちに体重を預けたら脚を前へ下ろす
  const tucked = THREE.MathUtils.clamp(s.tuck, 0, 1);
  const thigh = THREE.MathUtils.lerp(SEAT.thigh, TUCK.thigh, tucked) * tucked;
  const shin = THREE.MathUtils.lerp(SEAT.knee - SEAT.thigh, TUCK.shin, tucked) * tucked;
  const backAtFeet = (rig.thigh * Math.sin(thigh) - rig.shin * Math.sin(shin)) * (1 - s.k);

  // ---- 上半身 ----
  const seated = s.k;
  addRotation(pose, "spine", SLOUCH.spine * seated + 0.45 * s.lean + 0.07 * s.settle - 0.06 * s.alert, 0, 0);
  addRotation(pose, "chest", SLOUCH.chest * seated + 0.2 * s.lean + 0.04 * s.settle, 0, 0);
  // 前へかがんでも、顔は前を向いたまま。はっと顔を上げる
  const facing = SIT_YAW * s.face * s.k;
  addRotation(pose, "head", SLOUCH.head * seated - 0.38 * s.lean - 0.05 * s.settle - 0.2 * s.alert, -facing * 0.55, 0);
  addRotation(pose, "chest", 0, -facing * 0.2, 0);
  // はっとして、肩がすくむ
  addRotation(pose, "rightShoulder", 0, 0, -0.2 * s.alert);
  addRotation(pose, "leftShoulder", 0, 0, 0.2 * s.alert);
  // ふちに手をつく。腕を使う待機の動き・押す動き（パネル）のあいだは、手を離す
  // はっと気づいたときも、それまでふちから離していた手はその位置から動かす
  const idle = m.idle && ARM_ACTS.has(m.idle.act) ? idleWeight(m, true) : 0;
  const free = (1 - idle) * (1 - (m.tap?.k ?? 0));
  const h = s.hands * free;
  // 手をつく腕の形は、体つきで変わる（決めたキャラだけ。arm-fit.ts）
  const hands = rig.armFit?.seatHands ?? HANDS;
  for (const side of ["right", "left"] as const) {
    const sign = side === "right" ? 1 : -1;
    // 立つ前にかがむと、手でふちを押す（ひじが伸びて、肩が上がる）
    const push = s.lean;
    addRotation(pose, `${side}UpperArm`, hands.back * h - 0.25 * push * h, 0, sign * (hands.open * h - 0.12 * push * h));
    addRotation(pose, `${side}LowerArm`, 0, sign * hands.elbow * h * (1 - push), 0);
    addRotation(pose, `${side}Hand`, 0, 0, sign * hands.wrist * h);
  }
  // 後ろに手をついてぶらぶら：背中を後ろへ倒し、腕を後ろへ伸ばして、指先をふちにつく。顔は前を向いたまま
  const back = sitSwing(m).back * seated;
  if (back > 0) {
    addRotation(pose, "spine", LEAN_BACK.spine * back, 0, 0);
    addRotation(pose, "chest", LEAN_BACK.chest * back, 0, 0);
    addRotation(pose, "head", LEAN_BACK.head * back, 0, 0);
    for (const side of ["right", "left"] as const) {
      const sign = side === "right" ? 1 : -1;
      addRotation(pose, `${side}UpperArm`, LEAN_BACK.arm * back * h, 0, sign * LEAN_BACK.open * back * h);
      addRotation(pose, `${side}LowerArm`, 0, sign * LEAN_BACK.elbow * back * h, 0);
      addRotation(pose, `${side}Hand`, 0, 0, sign * LEAN_BACK.wrist * back * h);
    }
  }
  return { drop: before + (drop - before) * k, back: backAtFeet, k, turn: -facing * 0.75 };
}

/** 腰かけた脚を、ぶらぶら振る（待機の swing）。じっと座っているあいだも、ゆっくり小さく振る */
function swingLegs(seat: Pose, m: Motion, mocap: boolean) {
  const i = m.idle;
  const a = i?.act === "swing" ? idleWeight(m) : 0;
  if (mocap && i?.act === "swing") poseMocapSwing(seat, m, "legs");
  const proceduralSwing = mocap ? 0 : a;
  // 後ろに手をついてぶらぶら（sitSwingBack）は、足ぶらぶら（swing）とは別の振り
  const sw = sitSwing(m);
  const t = m.time;
  const fast = (2 * Math.PI * t) / SWING.time;
  const slow = (2 * Math.PI * t) / DANGLE.time;
  // じっと座っているあいだの振れ幅は、ゆっくり大きくなったり、ほとんど止まったりする
  const still = (1 - a - sw.a) * (0.65 + 0.3 * Math.sin(t * 0.29 + 1) + 0.15 * Math.sin(t * 0.67));
  for (const [side, phase] of [["left", 0], ["right", Math.PI]] as const) {
    // すねを前後に振る（前へ上がるのはマイナス）。足首は少し遅れてついてくる（フォロースルー）
    const shin = -Math.sin(fast + phase) * SWING.shin * proceduralSwing - Math.sin(slow + phase) * DANGLE.shin * still;
    addRotation(seat, `${side}LowerLeg`, shin, 0, 0);
    addRotation(seat, `${side}UpperLeg`, Math.sin(fast + phase - 0.4) * SWING.thigh * proceduralSwing, 0, 0);
    addRotation(seat, `${side}Foot`,
      Math.sin(fast + phase - SWING.lag) * SWING.foot * proceduralSwing + Math.sin(slow + phase - 0.8) * DANGLE.foot * still, 0, 0);
  }
  if (sw.a > 0) {
    const w = (2 * Math.PI * sw.t) / SIT_SWING.time;
    // 振れ幅は、1 往復ごとに少しずつ変える（毎回同じ大きさだと、機械のように見える）
    const big = (1 + SIT_SWING.vary * Math.sin(w * 0.29 + 1.3) * Math.sin(w * 0.13)) * sw.a;
    for (const [side, phase] of [["left", 0], ["right", Math.PI - SIT_SWING.offset]] as const) {
      addRotation(seat, `${side}LowerLeg`, -Math.sin(w + phase) * SIT_SWING.shin * big, 0, 0);
      addRotation(seat, `${side}UpperLeg`, Math.sin(w + phase - 0.4) * SIT_SWING.thigh * big, 0, 0);
      // 足首は、すねとほぼ逆向きに少し遅れて動く（すねが前へ上がると、つま先が垂れる）
      addRotation(seat, `${side}Foot`, Math.sin(w + phase - SIT_SWING.lag) * SIT_SWING.foot * big, 0, 0);
    }
  }
}

/**
 * 足ぶらぶらのあいだの上半身：脚の振りに合わせて、体が小さく左右にゆれ、頭が逆へかたむく（たのしそうに）
 */
export function swingBody(pose: Pose, m: Motion) {
  const i = m.idle;
  if (!m.sit || i?.act !== "swing") return;
  const a = idleWeight(m);
  const fast = (2 * Math.PI * m.time) / SWING.time;
  addRotation(pose, "spine", 0, 0, Math.sin(fast) * 0.025 * a);
  addRotation(pose, "head", -0.04 * a, Math.sin(m.time * 0.9) * 0.12 * a, -Math.sin(fast) * 0.05 * a);
}

/** 後ろに手をついてぶらぶら（sitSwingBack）のあいだの上半身：脚の振りに合わせて体が小さく左右にかたむき、首がゆっくり左右を向く */
export function sitSwingBody(pose: Pose, m: Motion) {
  const sw = sitSwing(m);
  if (sw.a <= 0) return;
  const w = (2 * Math.PI * sw.t) / SIT_SWING.time;
  // 後ろに手をついているあいだは、手で体を支えているので、体はほとんどかたむかない
  addRotation(pose, "spine", 0, 0, Math.sin(w) * SIT_SWING.sway * (sw.a - 0.8 * sw.back));
  addRotation(pose, "head", -0.03 * sw.a, Math.sin(sw.t * 0.7) * SIT_SWING.look * sw.a, -Math.sin(w - 0.3) * SIT_SWING.head * sw.a);
}

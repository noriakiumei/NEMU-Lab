import type { Motion } from "../character";
import { type ArmShape, poseArmTo, swingOut } from "./idle-pose";
import { addRotation, FINGER_CHAINS, type Pose } from "./motion";

// 人型の考え中（Motion.think。ani_考え中）の骨の角度と顔。いつ・どのくらいかはアプリ（actor/think.ts）が決める。
// 座っていても使えるように、上半身（背骨・胸・首・肩・腕・指）と目だけを動かす。腰と脚には触らない。
// 骨の決まりは motion.ts（頭は x をプラスでうつむき、y をプラスで画面の右を向く。z をプラスに回すと、頭の上が画面の左へ傾く）。
//
// 見せ方（人が考えるときの動き）：
// - タメ：ふっと息を吸って肩が上がり、少しうつむく
// - 頭が先に動き（首をかしげる）、少し遅れて片手があごへ上がる。手は体の外を回って上がる（弧）
// - 反対の手は、あごに当てた腕のひじの下へ入れて支える（腕を組むように）
// - 目は上のほう・横へ泳ぐ。ときどき首をかしげ直す（ばねで少し行きすぎてから止まる）
// - ときどき、あごに当てた人差し指で、とんとんする
// - 考えが抜けたら、ぱっと顔を上げる

/** あごに手を当てる腕の形（並びは idle-pose.ts の ArmShape）。NEMU. のモデルで、手が顔・髪・コートにめり込まない角度を測った */
const CHIN_ARM: ArmShape = [-0.62, -0.12, 1.82, 0.1, 0.62, -0.5, 0.3, 0.16];
/** 反対の手で、あごに当てた腕のひじを下から支える形 */
const PROP_ARM: ArmShape = [0.3, -0.45, 1.75, 0.2, 0.7, 0, 0.3, 0];
/** 首をかしげる角度（ラジアン。tilt が 1 のとき） */
const TILT = 0.2;
/** 背骨・胸も、首より小さく同じほうへ傾く（頭について行く） */
const TILT_SPINE = 0.035;
/** 目を泳がせる先へ、頭も少し向ける（ラジアン） */
const TURN = 0.12;
/** 目が上を見るとき、あごを少し上げる（ラジアン） */
const CHIN_UP = 0.07;

function smooth(t: number): number {
  const u = Math.min(1, Math.max(0, t));
  return u * u * (3 - 2 * u);
}

export interface ThinkResult {
  /** 目を向ける先（x：画面の右、y：上がプラス）と、その度合い（0〜1）。アプリのカーソルを見る目より先にする */
  eyes: { x: number; y: number; w: number };
}

/** 考え中の動きを、ポーズに足す */
export function poseThink(pose: Pose, m: Motion): ThinkResult {
  const out: ThinkResult = { eyes: { x: 0, y: 0, w: 0 } };
  const th = m.think;
  if (!th) return out;
  const k = th.k;
  // 頭が先に動き、腕はあとから追いかける（入るときも抜けるときも、腕のほうが遅れる）
  const head = smooth(k / 0.6);
  const arm = smooth((k - 0.2) / 0.8);
  const hand = th.side === 1 ? "right" : "left";
  const other = th.side === 1 ? "left" : "right";
  // 体の右手は画面の左にある。手の側へ首をかしげると、頭の上が画面の左へ傾く（z をプラス）
  const toHand = th.side;

  // タメ：息を吸って、肩が上がり、少しうつむく。余韻：ぱっと顔を上げ、背すじが伸びる
  const ready = th.ready;
  const release = th.release;
  addRotation(pose, "rightShoulder", 0, 0, -0.09 * ready);
  addRotation(pose, "leftShoulder", 0, 0, 0.09 * ready);
  addRotation(pose, "spine", -0.03 * release, 0, 0);
  addRotation(pose, "chest", -0.02 * ready - 0.03 * release, 0, 0);

  // 首をかしげ、目の向く先へ少し顔を向ける。上を見るときは、あごを少し上げる
  const up = Math.max(0, th.gaze.y);
  addRotation(
    pose,
    "head",
    0.07 * ready - CHIN_UP * up * head - 0.16 * release,
    TURN * th.gaze.x * head,
    TILT * toHand * th.tilt * head,
  );
  addRotation(pose, "chest", 0.02 * head, -0.06 * toHand * arm, TILT_SPINE * toHand * th.tilt * head);
  addRotation(pose, "spine", -0.02 * head, 0, TILT_SPINE * 0.6 * toHand * th.tilt * head);

  // あごに手を当てる。下ろした手は腰のポーチのすぐ外にあるので、ひじを外へ張って回してから上げる
  poseArmTo(pose, hand, CHIN_ARM, arm);
  swingOut(pose, hand, arm, 0.1);
  // 反対の手は、ひじの下へ。あごの手より少し遅れて
  const prop = smooth((k - 0.35) / 0.65);
  poseArmTo(pose, other, PROP_ARM, prop);
  swingOut(pose, other, prop, 0.08);
  // あごの手の指：軽くにぎり、人差し指だけ少し伸ばしてほおに沿わせる。とんとんは人差し指で
  const sign = hand === "left" ? 1 : -1;
  FINGER_CHAINS.forEach((chain, finger) => {
    const curl = finger === 1 ? 0.3 + 0.55 * th.tap : finger === 0 ? 0.4 : 0.85;
    chain.forEach((name, joint) => {
      const bend = finger === 0 ? [0.25, 0.65, 0.55][joint] : [0.95, 1.2, 0.72][joint];
      addRotation(pose, `${hand}${name}`, 0, finger === 0 && joint === 0 ? sign * 0.45 * curl * arm : 0,
        -sign * bend * curl * arm);
    });
  });
  // 支える手も、力を抜いて軽くにぎる
  const otherSign = -sign;
  FINGER_CHAINS.forEach((chain, finger) => {
    chain.forEach((name, joint) => {
      const bend = finger === 0 ? [0.2, 0.4, 0.3][joint] : [0.45, 0.6, 0.4][joint];
      addRotation(pose, `${other}${name}`, 0, 0, -otherSign * bend * prop);
    });
  });

  out.eyes = { x: th.gaze.x, y: th.gaze.y, w: head * (1 - release) };
  return out;
}

/**
 * 考え中の顔。考えているあいだは表情を変えず（目の向きだけ）、抜けたあとの余韻で surprised（ぱっと思いつく）。
 * それ以外のときは null
 */
export function thinkFace(m: Motion): { expression: string; fallback: string } | null {
  const th = m.think;
  if (!th || m.emotion !== "neutral") return null;
  if (th.release > 0.3) return { expression: "surprised", fallback: "surprised" };
  return null;
}

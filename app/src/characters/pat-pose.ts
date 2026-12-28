import type { Motion, PatMood } from "../character";
import { PHONE_ARM, poseArm, poseArmTo } from "./idle-pose";
import { nodOffAt, swayAt } from "./living";
import { addRotation, bendLegs, type Pose, type Rig, shiftWeight, tiptoe } from "./motion";

// 人型が頭を撫でられたとき（Motion.pat）の骨の角度と顔。いつ・どのくらいかはアプリ（actor/pat.ts）が決める。
// 骨の決まりは motion.ts（頭は x をプラスでうつむき、y をプラスで画面の右を向く。z をマイナスに回すと、体の上のほうが画面の右へ傾く）。
//
// 見せ方：
// - 触られた一瞬、肩がはねて背すじが伸びる（びくっ）
// - 撫でられているあいだ、首をすくめて少しうつむき、ひざをゆるめる。頭と上半身は、手のあるほうへ寄っていく（手に頭を押しつける）
// - わしゃわしゃされると、肩をすくめて小きざみにゆれ、両手が胸の前でぱたぱたする
// - 撫でつづけると、とろけて頭が下がり、ゆっくりゆれる
// - 手が離れたあと：more は、両手を胸の前でそろえて背伸びし、手を見上げる。shy は、両手を前でそろえて、もじもじ体をひねる

/** びくっ の長さ（秒）。actor/pat.ts の JOLT と同じ */
const JOLT = 0.34;
/** 手のあるほうへ寄るときの角度（ラジアン。手が頭の端にあるとき）：頭・背骨・胸 */
const LEAN = { head: 0.17, spine: 0.06, chest: 0.05 };
/** 手のあるほうへ腰を寄せる長さ（脚の長さとの比） */
const LEAN_HIPS = 0.03;
/** 首をすくめる：肩を上げる角度と、うつむく角度（ラジアン） */
const SHRUG = 0.17;
const NOD = 0.11;
/** ひざをゆるめる度合い（bendLegs の amount） */
const KNEES = 0.07;
/** 上半身が傾いても、手が腰のポーチに入らないよう、両腕を外へ開く角度（ラジアン） */
const ARM_OPEN = 0.07;

/** ゆれの速さ（ラジアン/秒）：わしゃわしゃ・とろけたとき・もじもじ。速さと大きさは living.ts の swayAt がばらつかせる */
const WIGGLE = 26;
const DRIFT = 1.5;
const SHY = 5.2;

export interface PatResult {
  /** 腰が下がった量・体が浮いた量（メートル） */
  drop: number;
  rise: number;
  /** 腰を横へ動かす長さ（メートル。プラスで体の左＝画面の右へ）。足は元の場所に残してある */
  shift: number;
}

function smooth(t: number): number {
  const u = Math.min(1, Math.max(0, t));
  return u * u * (3 - 2 * u);
}

/** 撫でられる動きを、ポーズに足す */
export function posePat(pose: Pose, rig: Rig, m: Motion): PatResult {
  const out: PatResult = { drop: 0, rise: 0, shift: 0 };
  const p = m.pat;
  if (!p) return out;
  const k = p.k;
  const leg = rig.thigh + rig.shin;
  const jolt = p.mood === "startled" ? Math.sin(Math.PI * Math.min(1, p.t / JOLT)) : 0;
  const ruffle = p.ruffle * k;
  const melt = p.melt * k;
  const more = p.mood === "more" ? p.after : 0;
  const shy = p.mood === "shy" ? p.after : 0;
  // 手のあるほうへ寄る。とろけているときは、手にもたれるように大きく
  const lean = p.sway * k * (1 + 0.5 * p.melt);
  // わしゃわしゃ：小きざみにゆれる
  const wiggle = swayAt(m.time, WIGGLE) * ruffle;
  const wiggleHead = swayAt(m.time - 0.04, WIGGLE) * ruffle;
  // とろけて、ゆっくりゆれる。眠くなると、こっくりする
  const drift = swayAt(m.time, DRIFT) * melt;
  const driftHead = swayAt(m.time - 0.3, DRIFT) * melt;
  const doze = nodOffAt(m.time) * smooth((p.melt - 0.85) / 0.15) * k;

  // 頭：手の重みでうつむき（手が真上にあるときがいちばん深い）、手のあるほうへ傾いて、撫でる向きへ少し引かれる
  const press = NOD * (1 - 0.35 * Math.min(1, p.sway * p.sway)) * k;
  addRotation(
    pose,
    "head",
    press + 0.1 * melt + 0.1 * doze - 0.12 * jolt + 0.05 * ruffle,
    0.09 * p.stroke * k,
    -LEAN.head * lean + 0.05 * wiggleHead + 0.04 * driftHead,
  );
  addRotation(pose, "spine", 0.03 * k + 0.05 * melt - 0.05 * jolt, 0, -LEAN.spine * lean + 0.015 * wiggle + 0.03 * drift);
  addRotation(pose, "chest", 0.03 * melt - 0.04 * jolt, 0, -LEAN.chest * lean + 0.015 * wiggle);
  // 首をすくめる
  const shrug = SHRUG * k + 0.14 * jolt + 0.1 * ruffle + 0.12 * shy + 0.06 * more;
  addRotation(pose, "rightShoulder", 0, 0, -shrug);
  addRotation(pose, "leftShoulder", 0, 0, shrug);

  // 腰も手のあるほうへ寄せる。足は床の元の場所に残す
  out.shift = LEAN_HIPS * leg * lean;
  out.drop += shiftWeight(pose, rig, out.shift, 0);
  // ひざをゆるめる。足の裏は床につけたまま
  const knees = KNEES * k + 0.08 * melt + 0.07 * ruffle + 0.04 * shy - 0.03 * jolt * k;
  out.drop += bendLegs(pose, rig, Math.max(0, knees), true);

  // 腕：上半身が傾いても、重さで真下に下がったまま。手が腰のポーチに入らないよう、少し外へ開く
  const hang = (LEAN.spine + LEAN.chest) * lean;
  const open = ARM_OPEN * k + 0.12 * jolt;
  // わしゃわしゃ：両手を胸の前に上げて、ぱたぱたする
  const flap = smooth(ruffle / 0.6);
  // 余韻：両手を胸の前でそろえる
  const hold = Math.max(more, shy);
  const front = Math.max(flap, hold);
  for (const side of ["right", "left"] as const) {
    const sign = side === "right" ? 1 : -1;
    // 肩を上げた分だけ腕が外へ開くので、戻す
    addRotation(pose, `${side}UpperArm`, 0, 0, sign * shrug + (hang - sign * open) * (1 - front));
    // 手を上げ下げする途中は、ひじを外へ張る（手が腰のポーチを通り抜けないように）
    addRotation(pose, `${side}UpperArm`, 0, 0, -sign * 0.12 * Math.sin(Math.PI * front ** 0.6));
    poseArmTo(pose, side, PHONE_ARM, front);
    // ぱたぱた：左右の前腕を、別々の速さで小さく振る
    poseArm(pose, side, 0, 0, 0.16 * swayAt(m.time, side === "right" ? 24 : 22, sign) * flap);
  }

  if (more > 0) {
    // もっと：背伸びして、離れていく手を見上げる（顔を向けるのは、アプリが渡す look）
    out.rise += tiptoe(pose, rig, 0.36 * more);
    addRotation(pose, "spine", -0.07 * more, 0, 0);
    addRotation(pose, "chest", -0.05 * more, 0, 0);
  }
  if (shy > 0) {
    // 照れる：うつむきかげんで、体を左右に小さくひねる（もじもじ）
    // 腰から始まり、背骨・胸・頭の順に遅れてついてくる
    const twist = (late: number) => swayAt(m.time - late, SHY) * shy;
    addRotation(pose, "hips", 0, 0.08 * twist(0), 0);
    addRotation(pose, "spine", 0.04 * shy, 0.1 * twist(0.05), 0);
    addRotation(pose, "chest", 0, 0.08 * twist(0.1), 0);
    addRotation(pose, "head", 0.1 * shy, -0.1 * twist(0.2), 0.07 * shy);
    out.rise += 0.012 * swayAt(m.time, SHY) ** 2 * shy;
  }
  return out;
}

/**
 * 撫でられているときの顔。expression は NEMU. のモデルに足してある表情の名前（squeeze・drowsy・teary・cat）か VRM の決まった表情、
 * fallback はその表情がないモデルで使う VRM の決まった表情、closed は表情のない体が目を閉じる度合い（0〜1）、
 * blush はほおを赤くする度合い（0〜1）。撫でられていなければ null
 */
export function patFace(m: Motion): { expression: string; fallback: string; closed: number; blush: number } | null {
  const p = m.pat;
  if (!p || Math.max(p.k, p.after) < 0.3) return null;
  // 曲に乗っているあいだは、ハートの目にしない
  const [expression, fallback, closed] = p.mood === "melty" && !m.groove ? ADORING : FACES[p.mood];
  return { expression, fallback, closed, blush: Math.max(p.k, p.after) };
}

/** 撫でられつづけて、とろけはじめたとき。このあと眠くなる（sleepy） */
const ADORING: [string, string, number] = ["heart", "relaxed", 0.6];
const FACES: Record<PatMood, [string, string, number]> = {
  startled: ["surprised", "surprised", 0],
  smile: ["happy", "happy", 1],
  tickled: ["squeeze", "happy", 1],
  melty: ["relaxed", "relaxed", 0.6],
  sleepy: ["drowsy", "relaxed", 0.85],
  enough: ["angry", "angry", 0],
  more: ["teary", "sad", 0],
  shy: ["cat", "happy", 0],
};

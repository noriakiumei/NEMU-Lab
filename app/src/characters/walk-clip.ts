import normal from "./clips/bn-walk-normal.json";
import active from "./clips/bn-walk-active.json";
import youthful from "./clips/bn-walk-youthful.json";
import feminine from "./clips/bn-walk-feminine.json";
import masculine from "./clips/bn-walk-masculine.json";
import elderly from "./clips/bn-walk-elderly.json";
import exhausted from "./clips/bn-walk-exhausted.json";
import { addRotation, type BoneName, type Pose, type Rig } from "./motion";

// ani_歩く の形：バンダイナムコ研究所のモーションデータ（Bandai-Namco-Research-Motiondataset-2、CC BY-NC 4.0）の歩きを、
// NEMU. の骨に合わせて変換したもの（変換は nemu/bn-motion/retarget.py）。ふだんは normal を使う。
// デバッグ用に、localStorage の nemu.walkClip にスタイル名（active・youthful など）を入れると切りかわり、off で前の式（gait と walkPose）に戻る。

interface Clip {
  samples: number;
  cyclePerLeg: number;
  dropPerLeg: number[];
  bones: Record<string, number[][]>;
}
const DEFAULT_CLIP = "normal";
const CLIPS: Record<string, Clip> = { normal, active, youthful, feminine, masculine, elderly, exhausted };

export function walkClip(): Clip | null {
  try {
    const id = globalThis.localStorage?.getItem("nemu.walkClip") || DEFAULT_CLIP;
    return id === "off" ? null : (CLIPS[id] ?? CLIPS[DEFAULT_CLIP] ?? null);
  } catch {
    return CLIPS[DEFAULT_CLIP] ?? null;
  }
}

/** 1歩（周期の半分）の長さ（メートル）。モデルの脚の長さに合わせる */
export function clipStep(clip: Clip, rig: Rig) {
  return (clip.cyclePerLeg / 2) * (rig.thigh + rig.shin);
}

/** walkPose と同じく、phase は π で1歩。腰が下がる量（メートル）を返す */
export function clipPose(clip: Clip, pose: Pose, rig: Rig, phase: number, weight: number): number {
  if (weight <= 0) return 0;
  const n = clip.samples;
  let u = ((phase / (2 * Math.PI)) % 1) * n;
  if (u < 0) u += n;
  const i = Math.floor(u);
  const f = u - i;
  const j = (i + 1) % n;
  for (const [name, frames] of Object.entries(clip.bones)) {
    const a = frames[i];
    const b = frames[j];
    addRotation(
      pose,
      name as BoneName,
      (a[0] + (b[0] - a[0]) * f) * weight,
      (a[1] + (b[1] - a[1]) * f) * weight,
      (a[2] + (b[2] - a[2]) * f) * weight,
    );
  }
  const d = clip.dropPerLeg;
  return (d[i] + (d[j] - d[i]) * f) * (rig.thigh + rig.shin) * weight;
}

import normal from "./clips/bn-walk-normal.json";
import active from "./clips/bn-walk-active.json";
import youthful from "./clips/bn-walk-youthful.json";
import feminine from "./clips/bn-walk-feminine.json";
import masculine from "./clips/bn-walk-masculine.json";
import elderly from "./clips/bn-walk-elderly.json";
import exhausted from "./clips/bn-walk-exhausted.json";
import body from "./clips/body-walk.json";
import nelka from "./clips/body-walk-nelka.json";
import { addRotation, type BoneName, type Pose, type Rig } from "./motion";

// ani_歩く の形。ふだんは body：骨格・足の支え・重心から、NEMU. の体つきに合わせて計算した歩き（tools/body-walk、決定 060）。
// ネルカは、ネルカの体つきで計算した nelka（どれを使うかは characters/index.ts で体に入れる）。
// ほかは、バンダイナムコ研究所のモーションデータ（Bandai-Namco-Research-Motiondataset-2、CC BY-NC 4.0）の歩きを
// NEMU. の骨に合わせて変換したもの（tools/bn-walk、決定 035）。
// デバッグ用に、localStorage の nemu.walkClip に名前（normal・active など）を入れると切りかわり、off で前の式（gait と walkPose）に戻る。

interface Clip {
  samples: number;
  cyclePerLeg: number;
  dropPerLeg: number[];
  /** 骨盤が、支える足のほうへ寄る長さ（体の左がプラス）と、前後へ動く長さ（前がプラス）。撮った歩きにはない */
  shiftPerLeg?: number[];
  slidePerLeg?: number[];
  /** 足が床についているコマ（左・右。1 = ついている）。撮った歩きにはない */
  contact?: number[][];
  bones: Record<string, number[][]>;
}
/** 脚の骨（足首まで） */
const LEG = /Leg|Foot/;
const DEFAULT_CLIP = "body";
const CLIPS: Record<string, Clip> = { body, nelka, normal, active, youthful, feminine, masculine, elderly, exhausted };

/** own は、その体のふだんの歩きの名前。localStorage の nemu.walkClip に名前があれば、そちらを使う */
export function walkClip(own = DEFAULT_CLIP): Clip | null {
  try {
    const id = globalThis.localStorage?.getItem("nemu.walkClip") || own;
    return id === "off" ? null : (CLIPS[id] ?? CLIPS[own] ?? null);
  } catch {
    return CLIPS[own] ?? null;
  }
}

/** 1歩（周期の半分）の長さ（メートル）。モデルの脚の長さに合わせる */
export function clipStep(clip: Clip, rig: Rig) {
  return (clip.cyclePerLeg / 2) * (rig.thigh + rig.shin);
}

/** 左右の足が 1 歩ずつ進む周期の、cycle（0 で左足、0.5 で右足が床に着く。gait.ts と同じ）にあたる phase（π で 1 歩）。足が着くコマが分からない歩きでは null */
export function clipPhase(clip: Clip, cycle: number): number | null {
  const left = clip.contact?.[0];
  const lands = left ? left.findIndex((on, i) => on > 0 && !(left[(i + left.length - 1) % left.length] > 0)) : -1;
  return lands < 0 ? null : 2 * Math.PI * (cycle + lands / clip.samples);
}

/** 歩きで骨盤が動く量（メートル）：下がる・体の左へ寄る・前へ出る */
export interface ClipMove {
  drop: number;
  shift: number;
  slide: number;
  /** 左右の足が床についているか（分からない歩きでは省く） */
  planted?: [boolean, boolean];
}

/** walkPose と同じく、phase は π で1歩。upper は脚のほか（骨盤・上半身・腕）の度合い（省くと weight と同じ）。骨盤が動く量を返す */
export function clipPose(clip: Clip, pose: Pose, rig: Rig, phase: number, weight: number, upper = weight): ClipMove {
  if (weight <= 0 && upper <= 0) return { drop: 0, shift: 0, slide: 0 };
  const n = clip.samples;
  let u = ((phase / (2 * Math.PI)) % 1) * n;
  if (u < 0) u += n;
  const i = Math.floor(u) % n;
  const f = u - Math.floor(u);
  const j = (i + 1) % n;
  for (const [name, frames] of Object.entries(clip.bones)) {
    const a = frames[i];
    const b = frames[j];
    const w = LEG.test(name) ? weight : upper;
    addRotation(
      pose,
      name as BoneName,
      (a[0] + (b[0] - a[0]) * f) * w,
      (a[1] + (b[1] - a[1]) * f) * w,
      (a[2] + (b[2] - a[2]) * f) * w,
    );
  }
  const leg = (rig.thigh + rig.shin) * upper;
  const at = (d?: number[]) => (d ? (d[i] + (d[j] - d[i]) * f) * leg : 0);
  return { drop: at(clip.dropPerLeg), shift: at(clip.shiftPerLeg), slide: at(clip.slidePerLeg), planted: clip.contact && [clip.contact[0][i] > 0, clip.contact[1][i] > 0] };
}

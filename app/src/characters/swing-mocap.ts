import * as THREE from "three";
import type { Motion } from "../character";
import { idleWeight } from "./idle-pose";
import { addRotation, type BoneName, type Pose } from "./motion";
import clip from "./clips/swing-mocap.json";

// #399 の「比較2」。複数の周期を補完した足の振りと、VRM に合わせた振り幅。
const tracks = [
  ["leftUpperLeg", 0.48, 0.15, 0.14],
  ["leftLowerLeg", 0.82, 0.25, 0.19],
  ["leftFoot", 1.04, 0.35, 0.24],
  ["rightUpperLeg", 0.48, 0.15, 0.14],
  ["rightLowerLeg", 0.82, 0.25, 0.19],
  ["rightFoot", 1.04, 0.35, 0.24],
  ["spine", 0.48, 0.45, 0.42],
  ["head", 0.48, 0.48, 0.40],
] as const satisfies readonly (readonly [BoneName, number, number, number])[];

export function poseMocapSwing(pose: Pose, m: Motion, part: "legs" | "upperBody") {
  const idle = m.idle;
  if (idle?.act !== "swing") return;
  const { frames, frameTime } = clip;
  const phase = (idle.t / frameTime) % frames.length;
  const i = Math.floor(phase);
  const blend = phase - i;
  const before = frames[i];
  const after = frames[(i + 1) % frames.length];
  const weight = idleWeight(m);
  for (let j = part === "legs" ? 0 : 6; j < (part === "legs" ? 6 : tracks.length); j++) {
    const [bone, x, y, z] = tracks[j];
    addRotation(
      pose,
      bone,
      THREE.MathUtils.lerp(before[j][0], after[j][0], blend) * x * weight,
      THREE.MathUtils.lerp(before[j][1], after[j][1], blend) * y * weight,
      THREE.MathUtils.lerp(before[j][2], after[j][2], blend) * z * weight,
    );
  }
}

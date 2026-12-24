import * as THREE from "three";
import type { Motion } from "../character";
import type { BoneName, Pose } from "./motion";
import clip from "./clips/jump-mocap.json";

// #379 の「比較(2)」を NEMU. の正規化した骨に焼いたデータ。
// 回転は立ち姿勢からの差分。drop は Actor が計算する空中の高さから引く腰の下がり量。
const bones = clip.bones as BoneName[];
const frames = clip.frames.map(({ drop, rotations }) => ({
  drop,
  rotations: rotations.map((q) => new THREE.Quaternion().fromArray(q).normalize()),
}));
const rest = new THREE.Quaternion();
const delta = new THREE.Quaternion();
const euler = new THREE.Euler();
const lastFrame = frames.length - 1;

export const MOCAP_JUMP = {
  crouch: clip.takeoffFrame * clip.frameTime,
  air: (clip.landingFrame - clip.takeoffFrame) * clip.frameTime,
  land: (lastFrame - clip.landingFrame) * clip.frameTime,
};

const phaseFrames = {
  crouch: [0, clip.takeoffFrame],
  air: [clip.takeoffFrame, clip.landingFrame],
  land: [clip.landingFrame, lastFrame],
} as const;

export function poseMocapJump(pose: Pose, jump: NonNullable<Motion["jump"]>): number {
  const [start, end] = phaseFrames[jump.phase];
  const frame = THREE.MathUtils.lerp(start, end, THREE.MathUtils.clamp(jump.k, 0, 1));
  const i = Math.floor(frame);
  const f = frame - i;
  const before = frames[i];
  const after = frames[Math.min(i + 1, lastFrame)];
  for (let index = 0; index < bones.length; index++) {
    const bone = bones[index];
    const rotation = pose[bone] ?? (pose[bone] = new THREE.Vector3());
    rest.setFromEuler(euler.set(rotation.x, rotation.y, rotation.z));
    delta.copy(before.rotations[index]).slerp(after.rotations[index], f);
    euler.setFromQuaternion(rest.multiply(delta));
    rotation.set(euler.x, euler.y, euler.z);
  }
  return THREE.MathUtils.lerp(before.drop, after.drop, f);
}

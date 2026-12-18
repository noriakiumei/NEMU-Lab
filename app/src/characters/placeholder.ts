import * as THREE from "three";
import { HumanoidBody } from "./humanoid";
import { idleFace } from "./idle-pose";
import { patFace } from "./pat-pose";
import { FINGER_CHAINS, type BoneName } from "./motion";

/** 仮の体の大きさ（メートル） */
const THIGH = 0.31;
const SHIN = 0.31;
const HIP = THIGH + SHIN; // 腰の高さ
const SHOULDER_UP = 0.46; // 腰から肩まで
const UPPER_ARM = 0.26;
const LOWER_ARM = 0.26;
const SHOULDER_X = 0.27; // 体の真ん中から肩まで
const HEAD_UP = 0.74; // 腰から頭の真ん中まで
const HEAD_R = 0.24;
/** まばたき 1 回の長さ（秒） */
const BLINK_TIME = 0.16;
/** 目の横の位置（右目・左目） */
const EYE_X = [-0.08, 0.08];
/** 背の高さ。VRM もこの高さにそろえて出す */
export const PLACEHOLDER_HEIGHT = HIP + HEAD_UP + HEAD_R;

/**
 * 仮の体。骨（関節）があり、VRM と同じ動きのコード（humanoid.ts）で動く。
 * 骨の決まりは motion.ts の Rig と同じ（T ポーズで回転 0、正面は +z）。
 * キャラの一覧（index.ts）で「仮の体」として選べる。NEMU. の VRM を読めないときも、これが出る
 */
export function createPlaceholderBody(): HumanoidBody {
  const body = new THREE.MeshStandardMaterial({ color: 0x8fb8ff, roughness: 0.6 });
  const skin = new THREE.MeshStandardMaterial({ color: 0xffe0c8, roughness: 0.7 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x334466, roughness: 0.4 });
  const bones: Partial<Record<BoneName, THREE.Object3D>> = {};

  /** 関節を作る。name があれば骨として登録する */
  const joint = (parent: THREE.Object3D, x: number, y: number, name?: BoneName) => {
    const j = new THREE.Group();
    j.position.set(x, y, 0);
    parent.add(j);
    if (name) bones[name] = j;
    return j;
  };
  /** 関節から dir の向き（x か y）に、長さ len の棒をのばす */
  const limb = (j: THREE.Object3D, len: number, r: number, dir: "+x" | "-x" | "-y", mat = body) => {
    const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, Math.max(len - r * 2, 0.01), 4, 10), mat);
    if (dir === "-y") {
      m.position.y = -len / 2;
    } else {
      m.rotation.z = Math.PI / 2;
      m.position.x = dir === "+x" ? len / 2 : -len / 2;
    }
    j.add(m);
  };

  const group = new THREE.Group();
  const hips = joint(group, 0, HIP, "hips");
  const spine = joint(hips, 0, 0, "spine");
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.25, 0.3, 8, 16), body);
  torso.position.y = 0.3;
  spine.add(torso);

  const head = joint(spine, 0, HEAD_UP - 0.2, "head");
  const face = new THREE.Mesh(new THREE.SphereGeometry(HEAD_R, 24, 16), skin);
  face.position.y = 0.2;
  head.add(face);
  // 目。向いている方向が分かるように
  const eyeWant = { x: 0, y: 0 };
  const eyeNow = { x: 0, y: 0 };
  const eyes = EYE_X.map((x) => {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.035, 12, 8), dark);
    eye.position.set(x, 0.22, HEAD_R - 0.02);
    eye.scale.z = 0.5;
    head.add(eye);
    return eye;
  });
  let nextBlink = 2;

  // 腕：右腕は -x、左腕は +x へのばす（T ポーズ）
  for (const [side, sign] of [
    ["right", -1],
    ["left", 1],
  ] as const) {
    const shoulder = joint(spine, sign * SHOULDER_X * 0.65, SHOULDER_UP, `${side}Shoulder`);
    const upper = joint(shoulder, sign * SHOULDER_X * 0.35, 0, `${side}UpperArm`);
    limb(upper, UPPER_ARM, 0.06, sign > 0 ? "+x" : "-x");
    const lower = joint(upper, sign * UPPER_ARM, 0, `${side}LowerArm`);
    const dir = sign > 0 ? "+x" : "-x";
    limb(lower, LOWER_ARM, 0.055, dir, skin);
    const hand = joint(lower, sign * LOWER_ARM, 0, `${side}Hand`);
    const palm = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), skin);
    palm.position.x = sign * 0.027;
    palm.scale.set(0.042, 0.019, 0.034);
    hand.add(palm);
    FINGER_CHAINS.forEach((chain, finger) => {
      const thumb = finger === 0;
      const lengths = thumb ? [0.026, 0.018, 0.015] : [0.026, 0.020, 0.016];
      let parent = hand;
      chain.forEach((name, index) => {
        const base = index === 0;
        const bone = joint(parent, sign * (base ? (thumb ? 0.025 : 0.059) : lengths[index - 1]), 0, `${side}${name}`);
        if (base) bone.position.z = 0.037 - finger * 0.014;
        limb(bone, lengths[index], 0.007, dir, skin);
        parent = bone;
      });
    });

    const thigh = joint(hips, sign * 0.12, 0, `${side}UpperLeg`);
    limb(thigh, THIGH, 0.09, "-y");
    const shin = joint(thigh, 0, -THIGH, `${side}LowerLeg`);
    limb(shin, SHIN, 0.08, "-y");
    const foot = new THREE.Mesh(new THREE.SphereGeometry(0.08, 12, 8), dark);
    foot.scale.set(1, 0.6, 1.5);
    foot.position.set(0, 0.03, 0.04);
    joint(shin, 0, -SHIN, `${side}Foot`).add(foot);
  }

  return new HumanoidBody({
    object: group,
    rig: { bones, thigh: THIGH, shin: SHIN, sole: { toe: 0.16, heel: 0.08, ankle: 0.018 } },
    height: PLACEHOLDER_HEIGHT,
    shoulder: HIP + SHOULDER_UP,
    armLength: UPPER_ARM + LOWER_ARM + 0.04,
    shoulderX: SHOULDER_X,
    head: { y: HIP + HEAD_UP, r: HEAD_R },
    idleSway: true,
    // まばたき（目を縦につぶす）。待機の動きで目を閉じるとき・撫でられてうれしいときも
    settle(m) {
      const t = m.time - nextBlink;
      const blink = t > 0 ? Math.max(0, 1 - Math.abs(t / (BLINK_TIME / 2) - 1)) : 0;
      if (t > BLINK_TIME) nextBlink = m.time + 2 + Math.random() * 3;
      const closed = Math.max(blink, idleFace(m).closed, patFace(m)?.closed ?? 0, (m.headBump?.pain ?? 0) * 0.85);
      for (const eye of eyes) eye.scale.y = Math.max(0.12, 1 - closed);
      // 目の向き：黒目だけの目なので、目ごと少し寄せる
      const follow = Math.min(1, m.dt * 16);
      eyeNow.x += (eyeWant.x - eyeNow.x) * follow;
      eyeNow.y += (eyeWant.y - eyeNow.y) * follow;
      eyes.forEach((eye, i) => eye.position.set(EYE_X[i] + eyeNow.x * 0.022, 0.22 + eyeNow.y * 0.018, HEAD_R - 0.02));
    },
    eyes(x, y) {
      eyeWant.x = x;
      eyeWant.y = y;
    },
    dispose() {
      group.traverse((o) => {
        if (o instanceof THREE.Mesh) o.geometry.dispose();
      });
      for (const m of [body, skin, dark]) m.dispose();
    },
  });
}

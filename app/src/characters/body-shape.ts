import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";

// 体（服も含む）の太さを、モデルの頂点から測る。踊りの腕が、体や服の中に入らないようにするのに使う（dance-pose.ts）。
// 人の腕の向きをそのまま写すと、肩より服のほうが広い・腕が短い・頭が大きいモデルでは、手とひじが体の中に入る。
//
// 向きは、どれも体の左が x のプラス、上が y、前が z。原点は、両方の上腕のつけ根の真ん中（T ポーズ）。

export interface BodyShape {
  /** いちばん上の輪切りの高さ（原点から上へ、メートル）と、輪切りの間隔 */
  top: number;
  step: number;
  /** 上から順の輪切り：横の半分の幅、前・後ろの厚み（メートル） */
  slices: { x: number; front: number; back: number }[];
  /** 頭：真ん中の高さ・前後の場所と半径 */
  head: { y: number; z: number; r: number };
  /** 上腕・前腕の長さと、腕（袖）の半径 */
  upper: number;
  fore: number;
  arm: number;
}

const STEP = 0.03;
/** 輪切りを作る範囲：原点から上へ・下へ（背の高さとの比） */
const ABOVE = 0.08;
const BELOW = 0.42;
/** この割合より多く、体の骨（腰〜首）についている頂点を体とみなす */
const MOSTLY = 0.6;
const LIMBS = ["leftShoulder", "rightShoulder", "leftUpperArm", "rightUpperArm", "leftUpperLeg", "rightUpperLeg", "head"] as const;

/** T ポーズのモデルから、体の太さを測る。測れなければ undefined */
export function measureBody(loaded: VRM, height: number, head?: { y: number; r: number }): BodyShape | undefined {
  const h = loaded.humanoid;
  const at = (name: Parameters<typeof h.getNormalizedBoneNode>[0]) => {
    const node = h.getNormalizedBoneNode(name);
    return node ? new THREE.Vector3().setFromMatrixPosition(node.matrixWorld) : null;
  };
  const [left, right, elbow, hand, hips, headAt] = [at("leftUpperArm"), at("rightUpperArm"), at("leftLowerArm"), at("leftHand"), h.getRawBoneNode("hips"), at("head")];
  if (!left || !right || !elbow || !hand || !hips || !headAt) return undefined;
  const origin = left.clone().add(right).multiplyScalar(0.5);
  const limbs = new Set<THREE.Object3D>();
  for (const name of LIMBS) h.getRawBoneNode(name)?.traverse((o) => limbs.add(o));
  const torso = new Set<THREE.Object3D>();
  hips.traverse((o) => void (limbs.has(o) || torso.add(o)));
  const fore = new Set<THREE.Object3D>();
  h.getRawBoneNode("leftLowerArm")?.traverse((o) => fore.add(o));
  h.getRawBoneNode("leftHand")?.traverse((o) => fore.delete(o));

  const count = Math.round((height * (ABOVE + BELOW)) / STEP) + 1;
  const top = height * ABOVE;
  const slices = Array.from({ length: count }, () => ({ x: 0, front: 0, back: 0 }));
  const sleeve: number[] = [];
  const v = new THREE.Vector3();
  const along = hand.clone().sub(elbow);
  const long = along.length();
  along.normalize();
  loaded.scene.traverse((node) => {
    const mesh = node as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh) return;
    const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
    if (!position || !skinIndex || !skinWeight) return;
    const bones = mesh.skeleton.bones;
    for (let i = 0; i < position.count; i++) {
      let body = 0;
      let arm = 0;
      for (let k = 0; k < 4; k++) {
        const bone = bones[skinIndex.getComponent(i, k)];
        const weight = skinWeight.getComponent(i, k);
        if (bone && torso.has(bone)) body += weight;
        if (bone && fore.has(bone)) arm += weight;
      }
      if (body < MOSTLY && arm < MOSTLY) continue;
      mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld);
      if (arm >= MOSTLY) {
        // 前腕の骨からの離れ具合（手首より先・ひじより手前は数えない）
        const on = v.clone().sub(elbow).dot(along);
        if (on > 0 && on < long) sleeve.push(v.clone().sub(elbow).addScaledVector(along, -on).length());
        continue;
      }
      const s = slices[Math.round((origin.y + top - v.y) / STEP)];
      if (!s) continue;
      s.x = Math.max(s.x, Math.abs(v.x - origin.x));
      s.front = Math.max(s.front, v.z - origin.z);
      s.back = Math.max(s.back, origin.z - v.z);
    }
  });
  if (slices.every((s) => s.x === 0)) return undefined;
  // 輪切りのあいだを通り抜けないよう、となりの輪切りの太いほうに合わせる
  const wide = slices.map((_, i) => {
    const near = slices.slice(Math.max(0, i - 1), i + 2);
    return { x: Math.max(...near.map((s) => s.x)), front: Math.max(...near.map((s) => s.front)), back: Math.max(...near.map((s) => s.back)) };
  });
  sleeve.sort((a, b) => a - b);
  const arm = THREE.MathUtils.clamp(sleeve[Math.floor(sleeve.length * 0.8)] ?? height * 0.03, height * 0.015, height * 0.06);
  const r = head?.r ?? height * 0.08;
  return {
    top,
    step: STEP,
    slices: wide,
    head: { y: (head?.y ?? headAt.y + r) - origin.y, z: headAt.z - origin.z, r },
    upper: left.distanceTo(elbow),
    fore: long,
    arm,
  };
}

/**
 * p（原点から。メートル）が、体か頭の中（半径 r だけ手前から）に入っていたら、外へ押し出す。side は、どちらの腕か（体の左が 1）。
 * 入っていた深さの目安（0〜1。0 なら外）を返す
 */
export function pushOut(shape: BodyShape, p: THREE.Vector3, r: number, side: 1 | -1): number {
  let deep = 0;
  // 頭：真ん中から外へ。真ん中を通るときに向きが飛ばないよう、自分の側の前へ少し寄せる
  const { head } = shape;
  const hx = p.x + side * head.r * 0.1;
  const hy = p.y - head.y;
  const hz = p.z - head.z + head.r * 0.2;
  const far = Math.hypot(hx, hy, hz);
  const out = head.r + r;
  if (far < out) {
    const grow = out / Math.max(far, out * 0.2);
    p.set(p.x + hx * (grow - 1), head.y + hy * grow, p.z + hz * (grow - 1));
    deep = 1 - far / out;
  }
  // 体：その高さの輪切り（だ円）の外へ
  const f = (shape.top - p.y) / shape.step;
  if (f <= -1) return deep;
  const last = shape.slices.length - 1;
  const i = Math.min(last, Math.max(0, Math.floor(f)));
  const u = Math.min(1, Math.max(0, f - i));
  const [a, b] = [shape.slices[i]!, shape.slices[Math.min(last, i + 1)]!];
  // いちばん上の輪切りより上は、すぼめて消す
  const fade = f < 0 ? 1 + f : 1;
  const x = (a.x + (b.x - a.x) * u) * fade;
  const front = (a.front + (b.front - a.front) * u) * fade;
  const back = (a.back + (b.back - a.back) * u) * fade;
  if (x <= 0) return deep;
  const rx = x + r;
  const rz = (front + back) / 2 + r;
  const zc = (front - back) / 2;
  const px = p.x / rx;
  const pz = (p.z - zc) / rz;
  const q = Math.hypot(px, pz);
  if (q >= 1) return deep;
  // 体の真ん中を通るときに向きが飛ばないよう、押し出す向きは、少し自分の側の前へ寄せる
  const dx = px + side * 0.15 * (1 - q);
  const dz = pz + 0.25 * (1 - q);
  const d = Math.hypot(dx, dz) || 1;
  p.x = (dx / d) * rx;
  p.z = zc + (dz / d) * rz;
  return Math.max(deep, 1 - q);
}

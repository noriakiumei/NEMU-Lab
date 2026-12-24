import type { VRM } from "@pixiv/three-vrm";
import type { Material, Mesh, Object3D } from "three";
import type { Actor } from "../actor";

export const FPS = 30;
const STRIDE = 11; // position (3), quaternion (4), scale (3), visible

/** 本体の物理とポーズを固定刻みで一度だけ計算する。逆送りや手動編集は計算済みの姿勢にだけ適用する。 */
export async function record(actor: Actor, root: Object3D, vrm: VRM, seconds: number) {
  const nodes: Object3D[] = [];
  const known = new Set<Object3D>();
  const materials = new Set<Material>();
  const expressions = vrm.expressionManager?.expressions ?? [];
  const frames: { transforms: Float32Array; weights: number[]; worn: number; opacity: number[] }[] = [];
  const last = Math.round(seconds * FPS);
  for (let frame = 0; frame <= last; frame++) {
    if (frame) actor.update(1 / FPS);
    // 小道具には、動きの途中で初めて作られるものもある。
    root.traverse(node => {
      if (known.has(node)) return;
      known.add(node);
      nodes.push(node);
      const material = (node as Mesh).material;
      if (material) for (const m of [material].flat()) materials.add(m);
    });
    const transforms = new Float32Array(nodes.length * STRIDE);
    nodes.forEach((node, index) => {
      const offset = index * STRIDE;
      node.position.toArray(transforms, offset);
      node.quaternion.toArray(transforms, offset + 3);
      node.scale.toArray(transforms, offset + 7);
      transforms[offset + 10] = Number(node.visible && (node === root || node.parent !== null));
    });
    const worn = (root.getObjectByName("worn-headphones") as Mesh | undefined)?.morphTargetInfluences?.[0] ?? 0;
    frames.push({ worn, transforms, weights: expressions.map(e => e.weight), opacity: Array.from(materials, m => m.opacity) });
    if (frame % 12 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  return (frame: number) => {
    const { transforms, weights, opacity, worn } = frames[frame];
    nodes.forEach((node, index) => {
      const offset = index * STRIDE;
      node.visible = transforms[offset + 10] === 1;
      if (offset >= transforms.length) return;
      node.position.fromArray(transforms, offset);
      node.quaternion.fromArray(transforms, offset + 3);
      node.scale.fromArray(transforms, offset + 7);
    });
    nodes.forEach(node => {
      const influences = (node as Mesh).morphTargetInfluences;
      if (node.name === "worn-headphones" && influences) influences[0] = worn;
    });
    expressions.forEach((e, index) => { e.weight = weights[index]; });
    vrm.expressionManager?.update();
    let index = 0;
    for (const m of materials) m.opacity = opacity[index++] ?? 1;
  };
}

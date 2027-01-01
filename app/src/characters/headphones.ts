import * as THREE from "three";
import { type BoneName, type Rig } from "./motion";

// 首に掛けたヘッドホン（モデルの中の NEMU_Headphones）を、手で持ち上げて頭に着ける（指示書 G）。
// 首に掛けているときは、モデルのものをそのまま使う。持ち上げるときは、同じ形を写した部品に替え、首の場所から頭の場所へ動かす
// （替えるときは同じ場所にあるので、跳ばない）。頭は帽子ぶんも入れると首まわりよりずっと大きいので、バンドは広がる。

/** 部品の名前の始まり */
const NAME = "NEMU_Headphones";
/** 元の形の寸法（モデルの単位。メートル）：輪の真ん中、輪の半径（横・奥）、カップとバンドの境目（z）、カップの真ん中 */
const HOOP = { y: 0.923, z: 0.065, a: 0.071, b: 0.083 };
const CUP_Z = 0.075;
const CUP = new THREE.Vector3(0.045, 0.897, 0.112);
/** カップの外側の向き（元の形で、体の左のカップ） */
const CUP_OUT = new THREE.Vector3(0.74, -0.17, 0.65).normalize();
/** 着けたとき：耳の高さ、奥行き、カップの横の場所、てっぺんの高さ、部品を大きくする割合 */
const WORN = { ear: 1.025, z: 0.02, side: 0.15, top: 1.185, scale: 1.35 };

export interface HeadphoneRig {
  /** k（0 = 首、1 = 耳）の場所に置く。骨の場所を求めたあとに呼ぶ。shown は、部品のほうを見せるか */
  place(k: number, shown: boolean): void;
  /** 置いた場所での、カップの外側の真ん中（ワールド）と、外への向き */
  cup(side: "left" | "right"): { at: THREE.Vector3; out: THREE.Vector3 };
}

const smooth = (x: number) => {
  const u = THREE.MathUtils.clamp(x, 0, 1);
  return u * u * (3 - 2 * u);
};

/** T ポーズで呼ぶ。ヘッドホンのないモデルでは undefined */
export function headphones(root: THREE.Object3D, bones: Rig["bones"]): HeadphoneRig | undefined {
  const originals: THREE.SkinnedMesh[] = [];
  root.traverse((o) => {
    const mesh = o as THREE.SkinnedMesh;
    if (mesh.isSkinnedMesh && (mesh.name.startsWith(NAME) || mesh.parent?.name.startsWith(NAME))) originals.push(mesh);
  });
  const { head, neck } = bones;
  const chest = bones["upperChest" as BoneName] ?? bones.chest;
  if (!originals.length || !head || !neck || !chest) return undefined;
  root.updateMatrixWorld(true);
  const s = root.scale.x;
  const inverse = (o: THREE.Object3D) => o.matrixWorld.clone().invert();
  const headInv = inverse(head);
  const neckInv = inverse(neck);
  const chestInv = inverse(chest);

  // 部品の原点は輪の真ん中。長さはモデルの単位のまま
  const center = new THREE.Vector3(0, HOOP.y, HOOP.z);
  const toCenter = new THREE.Matrix4().makeTranslation(center.x, center.y, center.z).premultiply(root.matrixWorld);
  const fromRoot = toCenter.clone().invert();
  // 着けたとき：輪を起こす（後ろのバンドが上、前のカップが下へ）
  const up = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
  const down = up.clone().invert();
  const middle = new THREE.Vector3(0, WORN.ear, WORN.z);
  const wornAt = new THREE.Matrix4().compose(middle, up, new THREE.Vector3(1, 1, 1)).premultiply(root.matrixWorld);

  // カップは向きを変えて横へ、バンドは帽子の外まわりへ広げる
  const turn = { 1: new THREE.Quaternion(), [-1]: new THREE.Quaternion() } as Record<1 | -1, THREE.Quaternion>;
  for (const sign of [1, -1] as const) {
    const out = new THREE.Vector3(CUP_OUT.x * sign, CUP_OUT.y, CUP_OUT.z);
    turn[sign].setFromUnitVectors(out, new THREE.Vector3(sign, 0, 0).applyQuaternion(down));
  }
  const cupFrom = (sign: number) => new THREE.Vector3(CUP.x * sign, CUP.y, CUP.z).sub(center);
  const cupTo = (sign: number) => new THREE.Vector3(WORN.side * sign, 0, 0).applyQuaternion(down);
  const stretch = (v: THREE.Vector3): THREE.Vector3 => {
    const sign = v.x >= 0 ? 1 : -1;
    if (v.z + center.z > CUP_Z) {
      return v.clone().sub(cupFrom(sign)).applyQuaternion(turn[sign as 1 | -1]).multiplyScalar(WORN.scale).add(cupTo(sign));
    }
    // 輪の上のいちばん近いところ（上半分の楕円）からのずれを残して、大きい輪へ移す。h は 0（カップの側）〜 1（真後ろ＝てっぺん）
    const angle = Math.atan2(Math.max(0, CUP_Z - center.z - v.z) / (HOOP.b + CUP_Z - center.z), Math.abs(v.x) / HOOP.a);
    const x = Math.cos(angle) * HOOP.a * sign;
    const z = CUP_Z - center.z - Math.sin(angle) * (HOOP.b + CUP_Z - center.z);
    const off = new THREE.Vector3(v.x - x, v.y - bandY(z), v.z - z).multiplyScalar(WORN.scale);
    const to = new THREE.Vector3(Math.cos(angle) * (WORN.side + 0.012) * sign, Math.sin(angle) * (WORN.top - WORN.ear), 0).applyQuaternion(down);
    return to.add(off);
  };
  /** バンドは、後ろほど少し高い */
  const bandY = (z: number) => THREE.MathUtils.lerp(0.93, 0.911, THREE.MathUtils.clamp((z + HOOP.b) / (HOOP.b + 0.02), 0, 1)) - center.y;

  const group = new THREE.Group();
  group.visible = false;
  const copies: THREE.Mesh[] = [];
  const v = new THREE.Vector3();
  for (const mesh of originals) {
    mesh.skeleton.update();
    const geometry = mesh.geometry.clone();
    const n = geometry.getAttribute("position").count;
    const from = new Float32Array(n * 3);
    const to = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld).applyMatrix4(fromRoot);
      v.toArray(from, i * 3);
      stretch(v).toArray(to, i * 3);
    }
    geometry.setAttribute("position", new THREE.BufferAttribute(from, 3));
    geometry.deleteAttribute("skinIndex");
    geometry.deleteAttribute("skinWeight");
    geometry.morphAttributes = { position: [new THREE.BufferAttribute(to, 3)] };
    geometry.morphTargetsRelative = false;
    const copy = new THREE.Mesh(geometry, mesh.material);
    copy.frustumCulled = false;
    copy.name = "worn-headphones";
    copy.renderOrder = mesh.renderOrder;
    copy.updateMorphTargets();
    copies.push(copy);
    group.add(copy);
  }
  root.add(group);

  const world = new THREE.Matrix4();
  const frame = (bone: THREE.Object3D, inv: THREE.Matrix4, at: THREE.Matrix4) =>
    new THREE.Matrix4().multiplyMatrices(bone.matrixWorld, inv).multiply(at);
  const parts = (m: THREE.Matrix4) => {
    const p = new THREE.Vector3(), q = new THREE.Quaternion(), c = new THREE.Vector3();
    m.decompose(p, q, c);
    return { p, q, c };
  };
  let wide = 0;
  return {
    place(k, shown) {
      const a = parts(frame(neck, neckInv, toCenter));
      const b = parts(frame(chest, chestInv, toCenter));
      const low = { p: a.p.lerp(b.p, 0.5), q: a.q.slerp(b.q, 0.5), c: a.c };
      const high = parts(frame(head, headInv, wornAt));
      // 先に広げながら上げ、頭を通ってから起こす
      wide = smooth(k / 0.45);
      const rise = smooth((k - 0.08) / 0.92);
      const tip = smooth((k - 0.4) / 0.6);
      const p = low.p.lerp(high.p, rise);
      const q = low.q.slerp(high.q, tip);
      // 通るあいだは、少し前へふくらんで動く
      p.add(new THREE.Vector3(0, 0, 0.05 * s * Math.sin(Math.PI * rise)).applyQuaternion(high.q.clone().multiply(down)));
      world.compose(p, q, low.c);
      group.matrix.copy(root.matrixWorld).invert().multiply(world);
      group.matrix.decompose(group.position, group.quaternion, group.scale);
      for (const copy of copies) if (copy.morphTargetInfluences) copy.morphTargetInfluences[0] = wide;
      group.visible = shown;
      for (const mesh of originals) mesh.visible = !shown;
    },
    cup(side) {
      const sign = side === "left" ? 1 : -1;
      const at = cupFrom(sign).lerp(cupTo(sign), wide);
      const out = new THREE.Vector3(CUP_OUT.x * sign, CUP_OUT.y, CUP_OUT.z).lerp(new THREE.Vector3(sign, 0, 0).applyQuaternion(down), wide).normalize();
      at.addScaledVector(out, 0.014);
      return { at: at.applyMatrix4(world), out: out.transformDirection(world) };
    },
  };
}

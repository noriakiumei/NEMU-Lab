import * as THREE from "three";

// 頭の表面（髪を含む）の形。頭の真ん中から見た向きごとに、表面までの距離を測っておく。
// 手を置く場所と、手が頭に埋まっていないかの検査に使う。

/** 口の頂点（メッシュと、頂点の番号） */
export interface MouthPart {
  mesh: THREE.Mesh;
  vertices: readonly number[];
}

/** 口の頂点を拾う。形（モーフ）で口を開ける体では、大きく動く頂点だけ。絵を替えて口を開ける体（morph なし）では、口の板ぜんぶ */
export function mouthPart(mesh: THREE.Mesh, morph?: number): MouthPart | null {
  if (morph === undefined) return { mesh, vertices: Array.from({ length: mesh.geometry.getAttribute("position").count }, (_, i) => i) };
  const moved = mesh.geometry.morphAttributes.position?.[morph];
  if (!moved) return null;
  const far = Array.from({ length: moved.count }, (_, i) => Math.hypot(moved.getX(i), moved.getY(i), moved.getZ(i)));
  const max = far.reduce((a, b) => Math.max(a, b), 0);
  if (max < 1e-6) return null;
  return { mesh, vertices: far.flatMap((d, i) => (d > max * 0.3 ? [i] : [])) };
}

const COLS = 24;
const ROWS = 12;
const v = new THREE.Vector3();
const origin = new THREE.Vector3();
const turn = new THREE.Quaternion();

export class HeadSurface {
  private constructor(
    /** 頭の真ん中（頭の骨の場所を原点に、頭の向きにそろえた座標。長さはメートル） */
    readonly center: THREE.Vector3,
    private readonly radius: Float32Array,
    /** 口の場所（頭から見た座標）。わからなければ null */
    readonly mouth: THREE.Vector3 | null = null,
  ) {}

  /** いまのポーズの頭から測る。head は正規化した頭の骨、top は頭の骨から頭頂までの高さ（メートル） */
  static measure(object: THREE.Object3D, head: THREE.Object3D, top: number, mouth: readonly MouthPart[] = []): HeadSurface {
    // 描く前に測っても頂点の場所が合うように、updateMatrixWorld で更新する（SkinnedMesh は updateWorldMatrix では追いつかない）
    object.parent?.updateWorldMatrix(true, false);
    object.updateMatrixWorld(true);
    const center = new THREE.Vector3(0, top * 0.5, 0);
    const inverse = head.getWorldQuaternion(new THREE.Quaternion()).invert();
    const from = new THREE.Vector3();
    const cells: number[][] = Array.from({ length: COLS * ROWS }, () => []);
    object.traverse((node) => {
      const mesh = node as THREE.SkinnedMesh;
      if (!mesh.isSkinnedMesh) return;
      // もとの頭の骨と、その下の骨（髪など）
      const raw = mesh.skeleton.bones.find((b) => /(^|_)head$/i.test(b.name));
      if (!raw) return;
      mesh.skeleton.update();
      raw.getWorldPosition(from);
      const under = mesh.skeleton.bones.map((b) => {
        for (let o: THREE.Object3D | null = b; o; o = o.parent) if (o === raw) return true;
        return false;
      });
      const index = mesh.geometry.getAttribute("skinIndex");
      const weight = mesh.geometry.getAttribute("skinWeight");
      for (let i = 0; i < index.count; i++) {
        let best = 0;
        for (let k = 1; k < 4; k++) if (weight.getComponent(i, k) > weight.getComponent(i, best)) best = k;
        if (!under[index.getComponent(i, best)]) continue;
        mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld).sub(from).applyQuaternion(inverse).sub(center);
        const r = v.length();
        // 長く垂れた髪・頭の上の飾りは、頭の表面に数えない
        if (r > top * 0.95 || r < 1e-4) continue;
        cells[HeadSurface.cell(Math.atan2(v.x, v.z), Math.asin(v.y / r))]!.push(r);
      }
    });
    const radius = new Float32Array(COLS * ROWS).fill(top * 0.5);
    cells.forEach((list, i) => {
      if (list.length < 4) return;
      list.sort((a, b) => a - b);
      // はねた毛先に引っぱられないよう、いちばん外ではなく 85% のところ
      radius[i] = list[Math.floor(list.length * 0.85)]!;
    });
    const at = mouth.length ? new THREE.Vector3() : null;
    for (const { mesh, vertices } of mouth) {
      for (const i of vertices) at!.add(mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld).sub(from).applyQuaternion(inverse));
    }
    at?.divideScalar(mouth.reduce((sum, part) => sum + part.vertices.length, 0));
    return new HeadSurface(center, radius, at);
  }

  private static cell(yaw: number, pitch: number): number {
    const c = Math.floor(((yaw / (Math.PI * 2) + 1.5) % 1) * COLS);
    const r = Math.min(ROWS - 1, Math.max(0, Math.floor((pitch / Math.PI + 0.5) * ROWS)));
    return Math.min(COLS - 1, c) + r * COLS;
  }

  /** 向き（yaw：0 が正面、プラスで体の左。pitch：プラスで上）の、表面までの距離（メートル）。となりの向きとなめらかにつなぐ */
  distance(yaw: number, pitch: number): number {
    const x = ((yaw / (Math.PI * 2) + 1.5) % 1) * COLS - 0.5;
    const y = Math.min(ROWS - 1, Math.max(0, (pitch / Math.PI + 0.5) * ROWS - 0.5));
    const c = Math.floor(x);
    const r = Math.min(ROWS - 2, Math.floor(y));
    const get = (i: number, j: number) => this.radius[((i + COLS) % COLS) + j * COLS]!;
    const mix = THREE.MathUtils.lerp;
    return mix(mix(get(c, r), get(c + 1, r), x - c), mix(get(c, r + 1), get(c + 1, r + 1), x - c), y - r);
  }

  /** ワールドの点を、頭から見た座標にする */
  static local(head: THREE.Object3D, world: THREE.Vector3): THREE.Vector3 {
    return world.sub(head.getWorldPosition(origin)).applyQuaternion(head.getWorldQuaternion(turn).invert());
  }

  /** 頭から見た座標の点を、ワールドの点にする */
  static world(head: THREE.Object3D, local: THREE.Vector3): THREE.Vector3 {
    return local.applyQuaternion(head.getWorldQuaternion(turn)).add(head.getWorldPosition(origin));
  }

  /** 向きの、表面の場所（頭から見た座標）。lift だけ表面から離す */
  point(yaw: number, pitch: number, lift: number, out: THREE.Vector3): THREE.Vector3 {
    const d = this.distance(yaw, pitch) + lift;
    return out.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)).multiplyScalar(d).add(this.center);
  }

  /** 頭から見た座標の点が、表面からどれだけ外にあるか（メートル。マイナスなら埋まっている） */
  outside(p: THREE.Vector3): number {
    v.copy(p).sub(this.center);
    const r = v.length();
    return r < 1e-6 ? -this.center.y : r - this.distance(Math.atan2(v.x, v.z), Math.asin(v.y / r));
  }
}

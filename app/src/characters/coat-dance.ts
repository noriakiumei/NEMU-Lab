import * as THREE from "three";

// 踊りの布：前もって計算しておいた布の動きを、踊りの拍に合わせて当てはめる（物理の計算はしない）。
// - 布の骨の点（247 個）は、体の骨から見た場所で持つ。体が少し違う動きをしても、布は体に付いてくる
// - 細かいしわは、少しの数の形（主成分）の足し合わせで持ち、モーフとして GPU で足す
// 作り方は bake/（TUF で計算する）。

export interface DanceTrack {
  id: string; beats: number; frames: number; points: number; verts: number[]; comps: number;
  /** 点ごとの、付いている体の骨（CoatCloth.bones の番号） */
  bone: Uint8Array; pos: Int16Array; posScale: number;
  /** 腕・脚の場所（腰から見た、ひじ・手首・ひざ・足首）。いまの体が計算したときの体と離れていないかを見る */
  joints: Float32Array;
  weights: Float32Array;
  /** メッシュごとに、形 comps 個ぶんの、場所と向きのずれ */
  shapes: { pos: Int16Array; posScale: number; nor: Int8Array; norScale: number }[];
}

/** ファイルの並び：4 バイトの長さ、JSON、8 バイトにそろえた中身 */
export function readTrack(buffer: ArrayBuffer): DanceTrack {
  const n = new DataView(buffer).getUint32(0, true);
  const h = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, n)));
  const base = Math.ceil((4 + n) / 8) * 8;
  const types = { u8: Uint8Array, i8: Int8Array, i16: Int16Array, f32: Float32Array } as const;
  const get = (k: string): any => { const [type, at, length] = h.parts[k] as [keyof typeof types, number, number]; return new types[type](buffer, base + at, length); };
  return { ...h, bone: get("bone"), pos: get("pos"), joints: get("joints"), weights: get("weights"), shapes: h.shapes.map((s: { posScale: number; norScale: number }, i: number) => ({ ...s, pos: get(`pos${i}`), nor: get(`nor${i}`) })) };
}

/** しわの形を足すメッシュに、モーフの入れ物を作る */
export class DanceWrinkles {
  private shown: DanceTrack | null = null;
  constructor(readonly meshes: THREE.Mesh[]) {}
  private readonly made = new Map<DanceTrack, { position: THREE.BufferAttribute[]; normal: THREE.BufferAttribute[] }[]>();
  /** 形を読める並びに直しておく。画面を止めないように、少しずつ */
  async ready(track: DanceTrack) {
    const all = [];
    for (const [m, mesh] of this.meshes.entries()) {
      const s = track.shapes[m]!, n = track.verts[m]!;
      if (mesh.geometry.getAttribute("position").count !== n) throw new Error("踊りの布が、このモデルのものではありません");
      const take = (from: Int16Array | Int8Array, scale: number, c: number) => { const a = new Float32Array(n * 3); for (let i = 0; i < a.length; i++) a[i] = from[c * n * 3 + i]! * scale; return new THREE.BufferAttribute(a, 3); };
      const position = [], normal = [];
      for (let c = 0; c < track.comps; c++) { position.push(take(s.pos, s.posScale, c)); normal.push(take(s.nor, s.norScale, c)); if (c % 4 === 3) await new Promise((k) => setTimeout(k)); }
      all.push({ position, normal });
    }
    this.made.set(track, all);
  }
  /** 形を入れかえる。踊りが変わったときの 1 回だけ */
  use(track: DanceTrack) {
    const made = this.made.get(track); if (track === this.shown || !made) return;
    this.shown = track;
    this.meshes.forEach((mesh, m) => {
      const g = mesh.geometry; g.dispose(); g.morphTargetsRelative = true;
      g.morphAttributes.position = made[m]!.position; g.morphAttributes.normal = made[m]!.normal;
      mesh.morphTargetInfluences = new Array(track.comps).fill(0);
      for (const mat of [mesh.material].flat()) mat.needsUpdate = true;
    });
  }
  set(values: Float32Array | null, k: number) {
    for (const mesh of this.meshes) { const w = mesh.morphTargetInfluences; if (w) for (let c = 0; c < w.length; c++) w[c] = values && k > 0 ? values[c]! * k : 0; }
  }
}

/** 踊りの at 拍めの、点の場所（世界）・しわの重み・体のずれを求める */
export class DancePlayer {
  readonly x: Float32Array;
  readonly weights: Float32Array;
  constructor(readonly track: DanceTrack) { this.x = new Float32Array(track.points * 3); this.weights = new Float32Array(track.comps); }

  private cut(at: number): [number, number, number, number, number] {
    const n = this.track.frames, s = ((((at / this.track.beats) % 1) + 1) % 1) * n, i = Math.floor(s) % n;
    return [(i + n - 1) % n, i, (i + 1) % n, (i + 2) % n, s - Math.floor(s)];
  }

  /** mats：体の骨の行列（12 個ずつ、CoatCloth と同じ並び） */
  sample(at: number, mats: Float32Array) {
    const { track, x } = this, [a, b, c, d, u] = this.cut(at), P = track.points * 3, { pos, bone } = track, q = track.posScale;
    // となり合う 4 コマを通る、なめらかな曲線
    const wa = 0.5 * u * (-1 + u * (2 - u)), wb = 1 + 0.5 * u * u * (-5 + 3 * u), wc = 0.5 * u * (1 + u * (4 - 3 * u)), wd = 0.5 * u * u * (u - 1);
    const A = a * P, B = b * P, C = c * P, D = d * P;
    for (let i = 0, k = 0; i < P; i += 3, k++) {
      const X = (pos[A + i]! * wa + pos[B + i]! * wb + pos[C + i]! * wc + pos[D + i]! * wd) * q, Y = (pos[A + i + 1]! * wa + pos[B + i + 1]! * wb + pos[C + i + 1]! * wc + pos[D + i + 1]! * wd) * q, Z = (pos[A + i + 2]! * wa + pos[B + i + 2]! * wb + pos[C + i + 2]! * wc + pos[D + i + 2]! * wd) * q, m = bone[k]! * 12;
      x[i] = mats[m]! * X + mats[m + 3]! * Y + mats[m + 6]! * Z + mats[m + 9]!; x[i + 1] = mats[m + 1]! * X + mats[m + 4]! * Y + mats[m + 7]! * Z + mats[m + 10]!; x[i + 2] = mats[m + 2]! * X + mats[m + 5]! * Y + mats[m + 8]! * Z + mats[m + 11]!;
    }
    const W = track.weights, n = track.comps;
    for (let i = 0; i < n; i++) this.weights[i] = W[a * n + i]! * wa + W[b * n + i]! * wb + W[c * n + i]! * wc + W[d * n + i]! * wd;
  }

  /** いまの体（腰から見た関節の場所。もとの大きさ）が、計算したときの体からいちばん離れている長さ */
  apart(at: number, joints: Float32Array): number {
    const [, b, c, , u] = this.cut(at), J = this.track.joints, n = joints.length; let far = 0;
    for (let i = 0; i < n; i += 3) far = Math.max(far, Math.hypot(...[0, 1, 2].map((k) => joints[i + k]! - J[b * n + i + k]! * (1 - u) - J[c * n + i + k]! * u)));
    return far;
  }
}

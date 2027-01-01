import * as THREE from "three";
import type { BoneName, Pose } from "./motion";

/**
 * 取り出しておいた動きのデータ（tools/mixamo-json/convert.mjs が作る JSON）。骨の角度は VRM の正規化した骨に付けかえ済みの
 * クォータニオンを、1 コマ 4 つずつ並べたもの。hips は腰の高さ（cm）、hipsRest は立っているときの腰の高さ（cm）
 */
export interface ClipData {
  source: string;
  duration: number;
  hipsRest: number;
  frames: number;
  hips: number[] | null;
  bones: Record<string, number[]>;
}

const q0 = new THREE.Quaternion();
const q1 = new THREE.Quaternion();
const euler = new THREE.Euler();

/** 動きのデータ 1 本。時間を指定して、骨の角度と腰の高さを取り出す（くり返さない。範囲の外は端の値） */
export class BakedClip {
  readonly duration: number;
  /** データの長さ 1（cm）が、このキャラで何メートルになるか */
  readonly unit: number;

  /** hipsHeight は、このキャラの立っているときの腰の高さ（メートル） */
  constructor(private readonly data: ClipData, hipsHeight: number) {
    this.duration = data.duration;
    this.unit = hipsHeight / data.hipsRest;
  }

  /** t 秒が、何コマ目（i）と次のコマ（i + 1）のあいだのどこ（k）か */
  private at(t: number): { i: number; k: number } {
    const f = (Math.min(Math.max(t, 0), this.duration) / this.duration) * (this.data.frames - 1);
    const i = Math.min(Math.floor(f), this.data.frames - 2);
    return { i, k: f - i };
  }

  /** t 秒の腰の高さ（メートル。データの床から） */
  hipsHeight(t: number): number {
    const h = this.data.hips;
    if (!h) return 0;
    const { i, k } = this.at(t);
    return (h[i] + (h[i + 1] - h[i]) * k) * this.unit;
  }

  /**
   * t 秒の骨の角度を、weight（0〜1）の分だけ pose に混ぜる（それまでの形を、weight の分だけこの動きの角度に置きかえる）。
   * VRM の upperChest・neck は NEMU. の動きでは使わないので、chest・head に足す
   */
  addTo(pose: Pose, t: number, weight: number) {
    if (weight <= 0) return;
    const { i, k } = this.at(t);
    for (const [bone, v] of Object.entries(this.data.bones)) {
      q0.fromArray(v, i * 4);
      q1.fromArray(v, i * 4 + 4);
      euler.setFromQuaternion(q0.slerp(q1, k), "XYZ");
      const merged = bone === "upperChest" || bone === "neck";
      const key = (bone === "upperChest" ? "chest" : bone === "neck" ? "head" : bone) as BoneName;
      const r = pose[key] ?? (pose[key] = new THREE.Vector3());
      if (merged) {
        r.x += euler.x * weight;
        r.y += euler.y * weight;
        r.z += euler.z * weight;
      } else {
        r.x += (euler.x - r.x) * weight;
        r.y += (euler.y - r.y) * weight;
        r.z += (euler.z - r.z) * weight;
      }
    }
  }
}

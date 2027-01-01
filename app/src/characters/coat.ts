import type { VRM } from "@pixiv/three-vrm";
import * as THREE from "three";
import { clamp } from "../stage";

// NEMU. のコートの形を、腕の上げ方に合わせて変える。
// モデルには、布のシミュレーションで作ったコートの形（モーフ）が、腕の角度ごとに入っている。
// 毎フレーム、いまの腕に近い形を混ぜるだけなので、布の計算はしない。
//
// モーフの名前は coat_<組>_<形>。
// - 組：B（両腕をいっしょに動かした）、L（左腕だけ）、R（右腕だけ）
// - 形：m35〜m5・5〜75（腕の高さ。度。水平が 0、m はマイナス）、fwd（腕を前に出す）、bent25・bent50・bent75（ひじを曲げて手を上げる）

type Side = "left" | "right";
type MorphMesh = THREE.Mesh & {
  morphTargetDictionary: Record<string, number>;
  morphTargetInfluences: number[];
};
/** 腕の状態：高さ（度）、前に出している度合い（0〜1）、ひじを曲げて手を上げている角度（度） */
type ArmState = [height: number, forward: number, bend: number];

/** 腕がこれより下（度）なら、コートはモデルのままの形 */
const REST = -52;
/** 腕のねじれ（度）がここまでなら形をそのまま使い、ここから先は使わない */
const TWIST_OK = 30;
const TWIST_MAX = 75;
/** ひじを曲げた形の角度（度） */
const BENDS = [25, 50, 75];
const BEND_STEP = 25;
const BEND_MAX = 75;
/** 布が腕についていく速さ（Hz）と、ゆれの収まりやすさ（1 より小さいと少しゆれる） */
const FREQUENCY = 3.2;
const DAMPING = 0.62;
/** 布が腕から遅れてよい幅（ArmState と同じ並び）。袖と布のあいだが伸びすぎないようにする */
const MAX_LAG: ArmState = [6, 0.08, 6];

const smooth = THREE.MathUtils.smoothstep;
const deg = THREE.MathUtils.radToDeg;

export class Coat {
  private readonly swing: Record<Side, { x: ArmState; v: ArmState } | null> = { left: null, right: null };
  private readonly weights = new Map<string, number>();

  /** コートの形が入っている VRM なら Coat を、入っていなければ null を返す */
  static from(vrm: VRM): Coat | null {
    const meshes: MorphMesh[] = [];
    vrm.scene.traverse((o) => {
      const mesh = o as MorphMesh;
      if (mesh.morphTargetDictionary && "coat_B_5" in mesh.morphTargetDictionary) meshes.push(mesh);
    });
    const first = meshes[0];
    if (!first) return null;
    const heights: number[] = [];
    for (const name of Object.keys(first.morphTargetDictionary)) {
      const m = /^coat_B_(m?)(\d+)$/.exec(name);
      if (m) heights.push(Number(m[2]) * (m[1] ? -1 : 1));
    }
    return new Coat(vrm, meshes, heights.sort((a, b) => a - b));
  }

  private constructor(
    private readonly vrm: VRM,
    private readonly meshes: MorphMesh[],
    /** 形がある腕の高さ（度。低い順） */
    private readonly heights: number[],
  ) {}

  /**
   * 毎フレーム、骨にポーズを当てたあと、vrm.update() の前に呼ぶ。
   * amount は、腕に合わせる度合い（0〜1）。形は立った姿勢で作ってあるので、しゃがむ・腹ばいになるあいだは 0 に近づけて、モデルのままの形に戻す
   */
  update(dt: number, amount = 1) {
    const left = this.follow("left", dt, amount);
    const right = this.follow("right", dt, amount);
    // 両腕に共通する分は B から、残りはそれぞれの腕の組から取る。両腕でも片腕でも、シミュレーションの形とぴったり合う
    const both = left.map((v, i) => Math.min(v, right[i]!)) as ArmState;
    this.weights.clear();
    this.add("B", both, 1);
    this.add("L", left, 1);
    this.add("L", both, -1);
    this.add("R", right, 1);
    this.add("R", both, -1);
    for (const mesh of this.meshes) {
      for (const [name, index] of Object.entries(mesh.morphTargetDictionary)) {
        if (!name.startsWith("coat_")) continue;
        const w = this.weights.get(name) ?? 0;
        mesh.morphTargetInfluences[index] = Math.abs(w) < 1e-5 ? 0 : w;
      }
    }
  }

  /** 腕の状態を、ばねで少し遅らせて追いかける */
  private follow(side: Side, dt: number, amount: number): ArmState {
    const goal = this.measure(side);
    goal[0] = REST + (goal[0] - REST) * amount;
    goal[1] *= amount;
    goal[2] *= amount;
    const s = (this.swing[side] ??= { x: [...goal], v: [0, 0, 0] });
    const steps = Math.max(1, Math.ceil(dt * 120));
    const h = dt / steps;
    const omega = 2 * Math.PI * FREQUENCY;
    for (let i = 0; i < 3; i++) {
      for (let k = 0; k < steps; k++) {
        s.v[i]! += ((goal[i]! - s.x[i]!) * omega * omega - 2 * DAMPING * omega * s.v[i]!) * h;
        s.x[i]! += s.v[i]! * h;
      }
      s.x[i] = clamp(s.x[i]!, goal[i]! - MAX_LAG[i]!, goal[i]! + MAX_LAG[i]!);
    }
    return s.x;
  }

  /** いまの骨から、腕の状態を測る（胸から見た向きなので、体が回っても変わらない） */
  private measure(side: Side): ArmState {
    const h = this.vrm.humanoid;
    const body = h.getNormalizedBoneNode("chest") ?? h.getNormalizedBoneNode("spine");
    const at = (bone: "UpperArm" | "LowerArm" | "Hand") =>
      h.getNormalizedBoneNode(`${side}${bone}`)?.getWorldPosition(new THREE.Vector3());
    const shoulder = at("UpperArm");
    const elbow = at("LowerArm");
    const hand = at("Hand");
    if (!body || !shoulder || !elbow || !hand) return [REST, 0, 0];

    const toBody = body.getWorldQuaternion(new THREE.Quaternion()).invert();
    const direction = (from: THREE.Vector3, to: THREE.Vector3) =>
      to.clone().sub(from).normalize().applyQuaternion(toBody);
    const upper = direction(shoulder, elbow);
    const lower = direction(elbow, hand);
    const arm = direction(shoulder, hand).add(upper).normalize();

    const top = this.heights[this.heights.length - 1]!;
    const height = deg(Math.asin(clamp(arm.y, -1, 1)));
    const out = side === "left" ? arm.x : -arm.x;
    const front = deg(Math.atan2(Math.max(arm.z, 0), Math.max(out, 1e-3)));
    const forward = smooth(front, 15, 80) * (1 - smooth(height, 40, 75));
    const upperHeight = deg(Math.asin(clamp(upper.y, -1, 1)));
    const bend =
      Math.min(BEND_MAX, deg(upper.angleTo(lower))) *
      smooth(lower.y - upper.y, 0.05, 0.5) *
      smooth(upperHeight, -50, -5) *
      (1 - forward);
    // 形は、腕をねじらずに横へ上げた・前へ出した姿勢で作ってある。腕を体の後ろへ振ったときと、
    // 真下から前へ振り上げたとき（腕がねじれる）は、合う形がないので、モデルのままの形に戻す
    const q = h.getNormalizedBoneNode(`${side}UpperArm`)!.quaternion;
    const twist = Math.abs(deg(2 * Math.atan2(q.x * Math.sign(q.w || 1), Math.abs(q.w))));
    const off = Math.max(smooth(-arm.z, 0.25, 0.7), smooth(twist, TWIST_OK, TWIST_MAX));
    return [clamp(height, REST, top) * (1 - off) + REST * off, forward * (1 - off), bend * (1 - off)];
  }

  /** 1つの組から、腕の状態に近い形を選び、scale 倍して足す */
  private add(set: "B" | "L" | "R", [height, forward, bend]: ArmState, scale: number) {
    const put = (shape: string, w: number) => {
      const name = `coat_${set}_${shape}`;
      if (w !== 0) this.weights.set(name, (this.weights.get(name) ?? 0) + w * scale);
    };
    const f = clamp(forward, 0, 1);
    const b = clamp(bend, 0, BEND_MAX) / BEND_STEP;
    const straight = 1 - Math.min(b, 1);

    // 高さ：となり合う2つの形のあいだ。いちばん下の形より低ければ、モデルのままの形とのあいだ
    const points = [REST, ...this.heights];
    const e = clamp(height, REST, points[points.length - 1]!);
    let i = 1;
    while (i < points.length - 1 && e > points[i]!) i++;
    const t = (e - points[i - 1]!) / (points[i]! - points[i - 1]!);
    const shape = (v: number) => (v < 0 ? `m${-v}` : `${v}`);
    if (i > 1) put(shape(points[i - 1]!), (1 - t) * (1 - f) * straight);
    put(shape(points[i]!), (i > 1 ? t : smooth(t, 0, 1)) * (1 - f) * straight);

    put("fwd", f * clamp(1 - Math.abs(e) / 50, 0, 1) * straight);
    BENDS.forEach((angle, n) => put(`bent${angle}`, clamp(1 - Math.abs(b - n - 1), 0, 1)));
  }
}

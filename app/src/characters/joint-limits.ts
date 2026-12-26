import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";

/**
 * 試作：ひじ・股関節・ひざの「曲がる範囲」と連動。
 * - ひざ：KNEE 度より深くは曲げない。足の場所はもとのままにし、足りない分は腰を上げる（深くしゃがみすぎない）。
 * - 股関節：HIP 度をこえた分の一部を、骨盤の後ろへの傾きと腰の丸まりに回す（太ももと胸の向きは変えない）。
 * - ひじ：ELBOW 度より深くは曲げない（手は少し外へ出る）。
 * 目安の角度は anatomy-rig（MIT）の表（ひじ 145 度）と、一般的な可動域を参考にした。
 */
export const LIMIT_K = { ON: 1, KNEE: 150, HIP: 120, HIP_SHARE: 0.6, HIP_MAX: 30, ELBOW: 150, LIFT: 1, HANDS: 1, FLOOR: 1 };
const RAD = Math.PI / 180, clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const a = new THREE.Quaternion(), c = new THREE.Quaternion(), r = new THREE.Quaternion(), u = new THREE.Vector3(), w = new THREE.Vector3(), d = new THREE.Vector3(), e = new THREE.Vector3(), h = new THREE.Vector3(), X = new THREE.Vector3(1, 0, 0);

/** 骨を、世界の向きで r だけ回す */
function turn(bone: THREE.Object3D, by: THREE.Quaternion) { bone.getWorldQuaternion(a).premultiply(by); bone.parent!.getWorldQuaternion(c); bone.quaternion.copy(c.invert()).multiply(a); bone.updateWorldMatrix(false, true); }
/** 骨の世界の向きを q にする */
function face(bone: THREE.Object3D, q: THREE.Quaternion) { bone.parent!.getWorldQuaternion(c); bone.quaternion.copy(c.invert()).multiply(q); bone.updateWorldMatrix(false, true); }
/** 2 本の骨（上・下）の曲げ（度。まっすぐが 0） */
function bend(upper: THREE.Object3D, lower: THREE.Object3D, end: THREE.Object3D) { upper.getWorldPosition(d); lower.getWorldPosition(e); end.getWorldPosition(h); return 180 - u.copy(d).sub(e).angleTo(w.copy(h).sub(e)) / RAD; }
/** 曲げを by 度だけ変える（正で深く） */
function flex(upper: THREE.Object3D, lower: THREE.Object3D, end: THREE.Object3D, by: number) { upper.getWorldPosition(d); lower.getWorldPosition(e); end.getWorldPosition(h); u.copy(d).sub(e); w.copy(h).sub(e); u.cross(w); if (u.lengthSq() < 1e-12) return; turn(lower, r.setFromAxisAngle(u.normalize(), -by * RAD)); }
/** 先（end）を target へ。曲げは max 度まで */
function reach(upper: THREE.Object3D, lower: THREE.Object3D, end: THREE.Object3D, target: THREE.Vector3, max: number) {
  upper.getWorldPosition(d); lower.getWorldPosition(e); end.getWorldPosition(h); const l1 = d.distanceTo(e), l2 = e.distanceTo(h), near = Math.sqrt(l1 * l1 + l2 * l2 - 2 * l1 * l2 * Math.cos((180 - max) * RAD));
  const want = clamp(target.distanceTo(d), near, l1 + l2 - 1e-5), now = 180 - bend(upper, lower, end), to = Math.acos(clamp((l1 * l1 + l2 * l2 - want * want) / (2 * l1 * l2), -1, 1)) / RAD;
  flex(upper, lower, end, now - to);
  upper.getWorldPosition(d); end.getWorldPosition(h); h.sub(d); u.copy(target).sub(d); if (h.lengthSq() > 1e-10 && u.lengthSq() > 1e-10) turn(upper, r.setFromUnitVectors(h.normalize(), u.normalize()));
}

export class JointLimits {
  readonly k = { ...LIMIT_K, ...((globalThis as { LK?: Partial<typeof LIMIT_K> }).LK ?? {}) };
  private readonly hips: THREE.Object3D; private readonly spine: THREE.Object3D; private readonly rest = new THREE.Quaternion();
  private readonly legs: THREE.Object3D[][] = []; private readonly arms: THREE.Object3D[][] = [];
  /** 測るため：ひざを戻した度、腰を上げた量（m、体の大きさ込み）、骨盤を傾けた度、ひじを戻した度 */
  readonly now = [0, 0, 0, 0];
  private readonly foot = [new THREE.Vector3(), new THREE.Vector3()]; private readonly fq = [new THREE.Quaternion(), new THREE.Quaternion()]; private readonly tq = [new THREE.Quaternion(), new THREE.Quaternion()]; private readonly sq = new THREE.Quaternion(); private readonly lift = new THREE.Vector3(); private readonly f = new THREE.Quaternion(); private readonly p = new THREE.Vector3(); private readonly hq = new THREE.Quaternion(); private readonly p2 = new THREE.Vector3(); private readonly hand = [new THREE.Vector3(), new THREE.Vector3()]; private readonly handQ = [new THREE.Quaternion(), new THREE.Quaternion()];

  constructor(private readonly vrm: VRM) {
    const raw = (n: string) => vrm.humanoid.getRawBoneNode(n as never)!;
    this.hips = raw("hips"); this.spine = raw("spine");
    vrm.scene.updateWorldMatrix(true, true);
    this.rest.copy(vrm.scene.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(this.hips.getWorldQuaternion(new THREE.Quaternion())));
    for (const side of ["left", "right"]) { this.legs.push([raw(`${side}UpperLeg`), raw(`${side}LowerLeg`), raw(`${side}Foot`)]); this.arms.push([raw(`${side}UpperArm`), raw(`${side}LowerArm`), raw(`${side}Hand`)]); }
  }

  /** 体の骨が決まったあと、肩の連動と服の計算の前に呼ぶ */
  update() {
    const { k, legs, arms, hips, spine, foot, fq, tq, lift, f, p } = this; if (!k.ON) return; this.now.fill(0);
    const floor = Math.min(legs[0]![2]!.getWorldPosition(d).y, legs[1]![2]!.getWorldPosition(e).y), len = legs[0]![0]!.getWorldPosition(d).distanceTo(legs[0]![1]!.getWorldPosition(e));
    for (const [i, [, , end]] of arms.entries()) { end!.getWorldPosition(this.hand[i]!); end!.getWorldQuaternion(this.handQ[i]!); }
    // ---- ひざ：深すぎる曲げを戻し、足はもとの場所に置く。届かない分は腰を上げる
    let n = 0; lift.set(0, 0, 0);
    for (const [i, [up, low, end]] of legs.entries()) { end!.getWorldPosition(foot[i]!); end!.getWorldQuaternion(fq[i]!); const over = bend(up!, low!, end!) - k.KNEE; if (over <= 0) continue; this.now[0] = Math.max(this.now[0]!, over); flex(up!, low!, end!, -over); end!.getWorldPosition(h); lift.add(p.copy(foot[i]!).sub(h)); n++; }
    if (n) {
      // 両足とも深いときだけ、腰そのものを動かす（片足だけなら、その足を伸ばすだけ）
      if (n === 2 && k.LIFT) { lift.multiplyScalar(0.5 * k.LIFT); this.now[1] = lift.length(); hips.getWorldPosition(p).add(lift); hips.parent!.worldToLocal(p); hips.position.copy(p); hips.updateWorldMatrix(false, true); }
      for (const [i, [up, low, end]] of legs.entries()) { reach(up!, low!, end!, foot[i]!, k.KNEE); face(end!, fq[i]!); }
    }
    // ---- 股関節：曲げすぎの分を、骨盤の傾きと腰の丸まりへ回す
    hips.getWorldQuaternion(f).multiply(a.copy(this.rest).invert()); const fi = c.copy(f).invert(); let over = 0;
    for (const [up, low] of legs) { up!.getWorldPosition(d); low!.getWorldPosition(e); e.sub(d).normalize().applyQuaternion(fi); over += Math.max(0, Math.atan2(e.z, -e.y) / RAD - k.HIP) / 2; }
    const tilt = Math.min(over * k.HIP_SHARE, k.HIP_MAX);
    if (tilt > 0.01) {
      this.now[2] = tilt; for (const [i, [up]] of legs.entries()) up!.getWorldQuaternion(tq[i]!); spine.getWorldQuaternion(this.sq);
      // 骨盤を後ろへ傾ける（体の左右の軸まわり。前が +z、左が +x なので、後ろへ倒すのは負の向き）
      u.copy(X).applyQuaternion(f); turn(hips, r.setFromAxisAngle(u, -tilt * RAD));
      for (const [i, [up]] of legs.entries()) face(up!, tq[i]!); face(spine, this.sq);
    }
    // ---- ひじ：深すぎる曲げを戻す（手の向きはそのまま）
    for (const [i, [up, low, end]] of arms.entries()) {
      // 床の近くにある手（足の高さから、太ももの長さの 0.2〜0.6 倍まで）は、床についている手とみなす
      const near = k.HANDS ? 1 - clamp((this.hand[i]!.y - floor) / len - 0.2, 0, 0.4) / 0.4 : 0;
      // ひじの範囲。床についている手は場所を優先するので、その分だけ範囲をゆるめる（体を支える手がずれると、動きがこわれるため）
      const o = bend(up!, low!, end!) - k.ELBOW, lim = k.ELBOW + Math.max(0, o) * near * k.FLOOR; if (o > 0) { this.now[3] = Math.max(this.now[3]!, o * (1 - near * k.FLOOR)); flex(up!, low!, end!, -o * (1 - near * k.FLOOR)); }
      // 腰や骨盤が動いた分、床の近くの手はもとの場所へ戻す。高い所の手（ひざの上など）は体といっしょに動かす
      if (near > 0 && (o > 0 || n === 2 || tilt > 0.01)) { end!.getWorldPosition(this.p2).lerp(this.hand[i]!, near); reach(up!, low!, end!, this.p2, lim); }
      face(end!, this.handQ[i]!);
    }
  }
}

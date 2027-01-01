import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";

/**
 * 試作：ひじ・股関節・ひざの「曲がる範囲」と連動。
 * - ひざ：KNEE 度より深くは曲げない。足の場所はもとのままにし、足りない分は腰を上げる（深くしゃがみすぎない）。
 * - 股関節：HIP 度をこえた分の一部を、骨盤の後ろへの傾きと腰の丸まりに回す（太ももと胸の向きは変えない）。
 * - ひじ：ELBOW 度より深くは曲げない（手は少し外へ出る）。
 * - 背骨：腰から胸までの回りを、人の背骨の配分に配り直す。ねじりは胸で、前後・左右の曲げは腰で多く受ける（腰の骨はほとんどねじれない）。胸の上の向きと手の場所は変えない。
 * 目安の角度は anatomy-rig（MIT）の表（ひじ 145 度）と、一般的な可動域を参考にした。
 */
/** SPINE：背骨の配り直し。BEND・TWIST は、腰（spine）まで・胸の下（chest）までに受ける割合（残りが胸の上） */
export const LIMIT_K = { ON: 1, KNEE: 150, HIP: 120, HIP_SHARE: 0.6, HIP_MAX: 30, ELBOW: 150, LIFT: 1, HANDS: 1, FLOOR: 1, SPINE: 1, BEND0: 0.5, BEND1: 0.8, TWIST0: 0.22, TWIST1: 0.63, KNEE_ROT: 20, KNEE_ROT_FROM: 30, KNEE_ROT_TO: 120, KNEE_HAND: 1, KNEE_HAND_NEAR: 0.5, KNEE_HAND_FAR: 1.2 };
const RAD = Math.PI / 180, clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const a = new THREE.Quaternion(), c = new THREE.Quaternion(), r = new THREE.Quaternion(), u = new THREE.Vector3(), w = new THREE.Vector3(), d = new THREE.Vector3(), e = new THREE.Vector3(), h = new THREE.Vector3(), X = new THREE.Vector3(1, 0, 0);

/** 骨を、世界の向きで r だけ回す */
function turn(bone: THREE.Object3D, by: THREE.Quaternion) { bone.getWorldQuaternion(a).premultiply(by); bone.parent!.getWorldQuaternion(c); bone.quaternion.copy(c.invert()).multiply(a); bone.updateWorldMatrix(false, true); }
/** 骨の世界の向きを q にする */
export function face(bone: THREE.Object3D, q: THREE.Quaternion) { bone.parent!.getWorldQuaternion(c); bone.quaternion.copy(c.invert()).multiply(q); bone.updateWorldMatrix(false, true); }
/** 2 本の骨（上・下）の曲げ（度。まっすぐが 0） */
function bend(upper: THREE.Object3D, lower: THREE.Object3D, end: THREE.Object3D) { upper.getWorldPosition(d); lower.getWorldPosition(e); end.getWorldPosition(h); return 180 - u.copy(d).sub(e).angleTo(w.copy(h).sub(e)) / RAD; }
/** 曲げを by 度だけ変える（正で深く） */
function flex(upper: THREE.Object3D, lower: THREE.Object3D, end: THREE.Object3D, by: number) { upper.getWorldPosition(d); lower.getWorldPosition(e); end.getWorldPosition(h); u.copy(d).sub(e); w.copy(h).sub(e); u.cross(w); if (u.lengthSq() < 1e-12) return; turn(lower, r.setFromAxisAngle(u.normalize(), -by * RAD)); }
/** 先（end）を target へ。曲げは max 度まで */
export function reach(upper: THREE.Object3D, lower: THREE.Object3D, end: THREE.Object3D, target: THREE.Vector3, max: number) {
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
    { const hq = this.hips.getWorldQuaternion(new THREE.Quaternion()).invert(); for (const n of ["spine", "chest", "upperChest"]) { const b = vrm.humanoid.getRawBoneNode(n as never); if (b) { this.back.push(b); this.backRest.push(hq.clone().multiply(b.getWorldQuaternion(new THREE.Quaternion()))); } } }
    this.rest.copy(vrm.scene.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(this.hips.getWorldQuaternion(new THREE.Quaternion())));
    for (const side of ["left", "right"]) { this.legs.push([raw(`${side}UpperLeg`), raw(`${side}LowerLeg`), raw(`${side}Foot`)]); this.arms.push([raw(`${side}UpperArm`), raw(`${side}LowerArm`), raw(`${side}Hand`)]); }
  }

  private readonly out = new THREE.Vector3(); private readonly ka = new THREE.Vector3(); private readonly kb = new THREE.Vector3(); private readonly seg = new THREE.Line3();
  private readonly back: THREE.Object3D[] = []; private readonly backRest: THREE.Quaternion[] = [];
  private readonly D = new THREE.Quaternion(); private readonly tw = new THREE.Quaternion(); private readonly sw = new THREE.Quaternion(); private readonly q1 = new THREE.Quaternion(); private readonly hw = new THREE.Quaternion(); private readonly top = new THREE.Quaternion(); private readonly S = new THREE.Quaternion(); private readonly T = new THREE.Quaternion(); private readonly part = new THREE.Quaternion();
  /** 測るため：腰・胸の下・胸の上のねじり（度）の、配り直す前と後。measure を立てたときだけ入る */
  readonly twist = [0, 0, 0, 0, 0, 0]; measure = false;
  /** 骨 bone の世界の向き world が、T ポーズから腰に対してどれだけ回ったか（体の向きの軸で） */
  private turned(bone: number, world: THREE.Quaternion, out: THREE.Quaternion) { const { q1, rest } = this; return out.copy(this.hw).invert().multiply(world).multiply(q1.copy(this.backRest[bone]!).invert()).premultiply(rest).multiply(q1.copy(rest).invert()); }
  /** 回り q を、背骨の軸まわりのねじり（tw）と、残りの曲げ（sw）に分ける */
  private split(q: THREE.Quaternion) { const { tw, sw, q1 } = this; if (q.w < 0) q.set(-q.x, -q.y, -q.z, -q.w); tw.set(0, q.y, 0, q.w); if (tw.lengthSq() < 1e-12) tw.identity(); else tw.normalize(); sw.copy(q).multiply(q1.copy(tw).invert()); }
  private twists(at: number) { const { back, D, tw } = this; let was = 0; for (let i = 0; i < 3; i++) { back[i]!.getWorldQuaternion(a); this.turned(i, a, D); this.split(D); const t = (2 * Math.atan2(tw.y, tw.w)) / RAD; this.twist[at + i] = t - was; was = t; } }
  /** 背骨の配り直し。背骨の骨が 3 つそろっているときだけ。配り直したら true */
  private share() {
    const { back, backRest, k, D, q1, hw, top, rest, S, T, part } = this; if (back.length !== 3) return false;
    this.hips.getWorldQuaternion(hw); back[2]!.getWorldQuaternion(top);
    if (this.measure) { this.twists(0); this.twists(3); }
    this.turned(2, top, D); if (2 * Math.acos(Math.min(1, Math.abs(D.w))) < RAD) return false;
    this.split(D); S.copy(this.sw); T.copy(this.tw);
    for (let i = 0; i < 2; i++) {
      // 腰からここまでに受ける分：曲げは BEND、ねじりは TWIST の割合
      part.identity().slerp(S, i ? k.BEND1 : k.BEND0).multiply(q1.identity().slerp(T, i ? k.TWIST1 : k.TWIST0));
      part.premultiply(q1.copy(rest).invert()).multiply(rest); face(back[i]!, a.copy(hw).multiply(part).multiply(backRest[i]!));
    }
    face(back[2]!, top);
    if (this.measure) this.twists(3);
    return true;
  }

  /** 体の骨が決まったあと、肩の連動と服の計算の前に呼ぶ */
  update() {
    const { k, legs, arms, hips, spine, foot, fq, tq, lift, f, p } = this; if (!k.ON) return; this.now.fill(0);
    const floor = Math.min(legs[0]![2]!.getWorldPosition(d).y, legs[1]![2]!.getWorldPosition(e).y), len = legs[0]![0]!.getWorldPosition(d).distanceTo(legs[0]![1]!.getWorldPosition(e));
    for (const [i, [, , end]] of arms.entries()) { end!.getWorldPosition(this.hand[i]!); end!.getWorldQuaternion(this.handQ[i]!); }
    // ---- 背骨：回りを配り直す。肩の場所が少し動くので、手はもとの場所と向きへ戻す
    if (k.SPINE && this.share()) for (const [i, [up, low, end]] of arms.entries()) { reach(up!, low!, end!, this.hand[i]!, 175); face(end!, this.handQ[i]!); }
    // ---- ひざ：深すぎる曲げを戻し、足はもとの場所に置く。届かない分は腰を上げる
    let n = 0; lift.set(0, 0, 0);
    for (const [i, [up, low, end]] of legs.entries()) { end!.getWorldPosition(foot[i]!); end!.getWorldQuaternion(fq[i]!); const over = bend(up!, low!, end!) - k.KNEE; if (over <= 0) continue; this.now[0] = Math.max(this.now[0]!, over); flex(up!, low!, end!, -over); end!.getWorldPosition(h); lift.add(p.copy(foot[i]!).sub(h)); n++; }
    if (n) {
      // 両足とも深いときだけ、腰そのものを動かす（片足だけなら、その足を伸ばすだけ）
      if (n === 2 && k.LIFT) { lift.multiplyScalar(0.5 * k.LIFT); this.now[1] = lift.length(); hips.getWorldPosition(p).add(lift); hips.parent!.worldToLocal(p); hips.position.copy(p); hips.updateWorldMatrix(false, true); }
      for (const [i, [up, low, end]] of legs.entries()) { reach(up!, low!, end!, foot[i]!, k.KNEE); face(end!, fq[i]!); }
    }
    // ---- ひざ：曲げるにつれて、すねが太ももに対して内へ回る（人では 120 度までに約 20 度）。足は置いたまま、ひざを外へ開く形で入れる
    if (k.KNEE_ROT) {
      hips.getWorldQuaternion(f).multiply(a.copy(this.rest).invert());
      for (const [i, [up, low, end]] of legs.entries()) {
        const t = Math.min(1, Math.max(0, (bend(up!, low!, end!) - k.KNEE_ROT_FROM) / (k.KNEE_ROT_TO - k.KNEE_ROT_FROM))); if (t <= 0) continue;
        end!.getWorldPosition(h); end!.getWorldQuaternion(fq[i]!); up!.getWorldPosition(d); low!.getWorldPosition(e);
        u.copy(h).sub(d); if (u.lengthSq() < 1e-10) continue; u.normalize(); w.copy(e).sub(d); p.copy(u).cross(w); const far = p.length(); if (far < 1e-6) continue;
        // ひざが外（体の横）へ動く向きを選ぶ。もう横を向いているひざは、それ以上開かない
        const side = p.dot(this.out.copy(X).applyQuaternion(f)) / far * (i ? -1 : 1);
        // ひざのそばに手があるとき（ひざを抱える、ひざの横の床を押す）は、開かない：手の場所は動きが決めているので、ひざのほうを手に入れない
        let free = 1; const { ka, kb, seg } = this;
        if (k.KNEE_HAND) for (const [, , hand] of arms) { hand!.getWorldPosition(ka); for (const [x, y] of [[d, e], [e, h]] as const) { seg.set(x, y).closestPointToPoint(ka, true, kb); free = Math.min(free, Math.min(1, Math.max(0, (ka.distanceTo(kb) / len - k.KNEE_HAND_NEAR) / (k.KNEE_HAND_FAR - k.KNEE_HAND_NEAR)))); } }
        if (free <= 0) continue;
        turn(up!, r.setFromAxisAngle(u, k.KNEE_ROT * t * free * side * RAD)); face(end!, fq[i]!);
      }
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

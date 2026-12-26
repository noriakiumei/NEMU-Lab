import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";
import { face, reach } from "./joint-limits";

/**
 * 試作：作り直し中のモデルに足した関節の骨（J_rig_…）を動かす。骨がないモデルでは何もしない。
 * - 背骨と首の間の骨（J_rig_back_1・J_rig_back_2・J_rig_neck_1）：すぐ上の骨の回りを半分ずつ受け持つ（折れずに丸く曲がる）
 * - ねじりの骨（上腕・太もも・前腕）：ねじりの半分を受け持つ（肩・股のつけ根と手首で、面がねじ切れない）
 * - ひじ・ひざの骨：曲げの半分の向きを向く（曲げたときに関節が細くならない）
 * 人の骨 52 本の最後の向きは変えない。鎖骨（J_rig_clavicle_…）は shoulder-rhythm.ts が動かす。
 */
const q = new THREE.Quaternion(), t = new THREE.Quaternion(), ID = new THREE.Quaternion();
/** 回り r の、軸 a まわりのねじりを out へ */
function twist(r: THREE.Quaternion, a: THREE.Vector3, out: THREE.Quaternion) { const d = r.x * a.x + r.y * a.y + r.z * a.z; out.set(a.x * d, a.y * d, a.z * d, r.w); if (out.lengthSq() < 1e-12) return out.identity(); out.normalize(); if (out.w < 0) out.set(-out.x, -out.y, -out.z, -out.w); return out; }

interface Half { mid: THREE.Object3D; bone: THREE.Object3D; rest: THREE.Quaternion }
interface Twist { helper: THREE.Object3D; bone: THREE.Object3D; rest: THREE.Quaternion; axis: THREE.Vector3; k: number; own: boolean }

export class RigJoints {
  private readonly halves: Half[] = []; private readonly twists: Twist[] = []; private readonly bends: Half[] = [];
  private readonly arms: THREE.Object3D[][] = []; private readonly hand = [new THREE.Vector3(), new THREE.Vector3()]; private readonly handQ = [new THREE.Quaternion(), new THREE.Quaternion()]; private readonly scene: THREE.Object3D;
  /** 測るため：ねじりの骨が受け持った角度の最大（度）。measure を立てたときだけ */
  readonly now = [0, 0, 0]; measure = false;

  /** 足した骨があれば作る。なければ null */
  static find(vrm: VRM): RigJoints | null { return vrm.scene.getObjectByName("J_rig_back_1") ? new RigJoints(vrm) : null; }

  private constructor(vrm: VRM) {
    const raw = (n: string) => vrm.humanoid.getRawBoneNode(n as never), by = (n: string) => vrm.scene.getObjectByName(n);
    const half = (name: string, bone: string) => { const mid = by(name), b = raw(bone); if (mid && b && b.parent === mid) this.halves.push({ mid, bone: b, rest: b.quaternion.clone() }); };
this.scene = vrm.scene;
        half("J_rig_back_1", "chest"); half("J_rig_back_2", "upperChest"); half("J_rig_neck_1", "head");
    for (const [S, s] of [["L", "left"], ["R", "right"]] as const) {
      const tw = (name: string, bone: string, child: string, k: number, own: boolean) => { const helper = by(name), b = raw(bone), c = raw(child); if (helper && b && c) this.twists.push({ helper, bone: own ? b : c, rest: (own ? b : c).quaternion.clone(), axis: c.position.clone().normalize(), k, own }); };
      // 上腕と太もも：自分のねじりを半分戻す。前腕：手のねじりを半分受ける
      tw(`J_rig_twist_upperArm_${S}`, `${s}UpperArm`, `${s}LowerArm`, -0.5, true); tw(`J_rig_twist_upperLeg_${S}`, `${s}UpperLeg`, `${s}LowerLeg`, -0.5, true); tw(`J_rig_twist_lowerArm_${S}`, `${s}LowerArm`, `${s}Hand`, 0.5, false);
      // 上腕と前腕は 3 本に分ける（ねじりの 25・50・75 %）。150 度をこえるねじりでも、腕が細くつぶれにくい
      tw(`J_rig_twist_upperArm_25_${S}`, `${s}UpperArm`, `${s}LowerArm`, -0.75, true); tw(`J_rig_twist_upperArm_75_${S}`, `${s}UpperArm`, `${s}LowerArm`, -0.25, true);
      tw(`J_rig_twist_lowerArm_25_${S}`, `${s}LowerArm`, `${s}Hand`, 0.25, false); tw(`J_rig_twist_lowerArm_75_${S}`, `${s}LowerArm`, `${s}Hand`, 0.75, false); tw(`J_rig_twist_lowerLeg_${S}`, `${s}LowerLeg`, `${s}Foot`, 0.5, false);
      { const [u, l, h] = [raw(`${s}UpperArm`), raw(`${s}LowerArm`), raw(`${s}Hand`)]; if (u && l && h) this.arms.push([u, l, h]); }
      const bend = (name: string, bone: string) => { const mid = by(name), b = raw(bone); if (mid && b) this.bends.push({ mid, bone: b, rest: b.quaternion.clone() }); };
      bend(`J_rig_elbow_${S}`, `${s}LowerArm`); bend(`J_rig_knee_${S}`, `${s}LowerLeg`);
    }
  }

  /** 体の骨を読む前に呼ぶ：間の骨をまっすぐに戻す */
  reset() { for (const h of this.halves) h.mid.quaternion.identity(); }

  /** 体の骨が決まったあと、服の計算の前に呼ぶ */
  update() {
    this.now.fill(0);
    // 間の骨：上の骨の回り（T ポーズから）を半分ずつに分ける。上の骨の最後の向きは変わらない
    for (const [i, [, , h]] of this.arms.entries()) { h!.getWorldPosition(this.hand[i]!); h!.getWorldQuaternion(this.handQ[i]!); }
    for (const { mid, bone, rest } of this.halves) { q.copy(bone.quaternion).multiply(t.copy(rest).invert()); if (q.w < 0) q.set(-q.x, -q.y, -q.z, -q.w); mid.quaternion.copy(ID).slerp(q, 0.5); bone.quaternion.copy(mid.quaternion).multiply(rest); }
    // 間の骨で肩の場所が少し動くので、手はもとの場所と向きへ戻す（動きは手の場所で作ってあるため）
    if (this.halves.length) { this.scene.updateWorldMatrix(false, true); for (const [i, [u, l, h]] of this.arms.entries()) { reach(u!, l!, h!, this.hand[i]!, 175); face(h!, this.handQ[i]!); } }
    for (const [i, { helper, bone, rest, axis, k, own }] of this.twists.entries()) {
      // own：自分の向き（T ポーズから、自分の軸で）。そうでなければ、子の向き（親＝自分の軸で）
      if (own) q.copy(t.copy(rest).invert()).multiply(bone.quaternion); else q.copy(bone.quaternion).multiply(t.copy(rest).invert());
      twist(q, axis, t); helper.quaternion.copy(ID).slerp(t, Math.abs(k)); if (k < 0) helper.quaternion.invert();
      if (this.measure) this.now[i % 3] = Math.max(this.now[i % 3]!, (2 * Math.acos(Math.min(1, helper.quaternion.w)) * 180) / Math.PI);
    }
    for (const { mid, bone, rest } of this.bends) { q.copy(bone.quaternion).multiply(t.copy(rest).invert()); if (q.w < 0) q.set(-q.x, -q.y, -q.z, -q.w); mid.quaternion.copy(ID).slerp(q, 0.5); }
  }
}

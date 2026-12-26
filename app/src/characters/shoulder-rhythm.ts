import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";

/**
 * 試作：肩の連動（腕の向きに合わせて、鎖骨と肩甲骨を動かす）。設定の「関節の動き」で選んだときだけ使う（joint-choice.ts）。
 * 調整する値は、測る道具から globalThis.JK で変えられる。SCAP 1 が肩甲骨つき（setupScapula）、0 は肩の骨を回すだけの前の形。
 * 腕を前へ出すと肩が前へ出て胸が閉じ、後ろへ引くと肩が後ろへ引けて胸が開く。腕を上げると肩も上がる。
 * 腕の向きそのものは変えない（回る中心だけが動く）。動く範囲の数字は anatomy-rig（MIT）の表を参考にした。
 */
export const JOINT_K = { ON: 1, ELEV: 0.05, ELEV_FROM: 0, ELEV_MAX: 9, FRONT: 0.3, BACK: 0.8, PRO_MAX: 25, RET_MAX: 25, CAP: 1, REACH: 0.5, KEEP: 1, SWIVEL: 1, DEEP0: 115, DEEP1: 140, SCAP: 1, PIVOT: 1, TREL: 1, UPR: 0.325, UP_MAX: 55, FIT: 0, TILT: 0.175, TILT_MAX: 26, RET_EL: 0.13, RET_EL_MAX: 20, SCALE3: 1 };
const RAD = Math.PI / 180, X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1);
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const smooth = (v: number, a: number, b: number) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

export class ShoulderRhythm {
  readonly k = { ...JOINT_K, ...((globalThis as { JK?: Partial<typeof JOINT_K> }).JK ?? {}) };
  private readonly chest: THREE.Object3D; private readonly rest = new THREE.Quaternion();
  private readonly sides: { sg: number; clav: THREE.Object3D; arm: THREE.Object3D; fore: THREE.Object3D; hand: THREE.Object3D }[] = [];
  /** いまの肩の角度（度）。左の前後・上下、右の前後・上下。測るため */
  readonly now = [0, 0, 0, 0];
  private readonly q = new THREE.Quaternion(); private readonly f = new THREE.Quaternion(); private readonly fi = new THREE.Quaternion(); private readonly a = new THREE.Quaternion(); private readonly c = new THREE.Quaternion(); private readonly p = new THREE.Quaternion(); private readonly h = new THREE.Vector3(); private readonly h0 = new THREE.Vector3(); private readonly e0 = new THREE.Vector3(); private readonly u = new THREE.Vector3(); private readonly w = new THREE.Vector3(); private readonly hq = new THREE.Quaternion(); private readonly d = new THREE.Vector3(); private readonly e = new THREE.Vector3(); private readonly r1 = new THREE.Quaternion(); private readonly r2 = new THREE.Quaternion();

  constructor(private readonly vrm: VRM) {
    const raw = (n: string) => vrm.humanoid.getRawBoneNode(n as never)!;
    this.chest = raw("upperChest") ?? raw("chest");
    vrm.scene.updateWorldMatrix(true, true);
    // T ポーズのときの胸の向き（体の前後左右を知るため）
    this.rest.copy(vrm.scene.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(this.chest.getWorldQuaternion(new THREE.Quaternion())));
    for (const [side, sg] of [["left", 1], ["right", -1]] as const) this.sides.push({ sg, clav: raw(`${side}Shoulder`), arm: raw(`${side}UpperArm`), fore: raw(`${side}LowerArm`), hand: raw(`${side}Hand`) });
    if (this.k.SCAP) this.setupScapula();
    if (this.k.CAP) this.reweight();
  }

  /**
   * 肩甲骨つきの肩（SCAP）。なべさんの gait-motion-lab（MIT）の肩の組み立てを、この体の大きさに合わせて写したもの。
   * 胸の中心のすぐ横（胸鎖関節 SC）から鎖骨が出て、その先（肩鎖関節 AC）に肩甲骨が付き、肩甲骨に腕の関節（GL）が付く。
   * 肩甲骨の内側のふちの 1 点が、胸の丸み（楕円体）の上を滑るように、肩甲骨の向きを決める。
   * 長さの単位 u は、腕の関節の左右の位置を 17 として決める（もとのコードの肩幅 34cm にあたる）。
   */
  private setupScapula() {
    const { vrm } = this, S = vrm.scene.getWorldScale(new THREE.Vector3()).x, cp = this.chest.getWorldPosition(new THREE.Vector3()), F = this.chest.getWorldQuaternion(new THREE.Quaternion()).multiply(this.rest.clone().invert()), Fi = F.clone().invert();
    const M = (o: THREE.Object3D) => o.getWorldPosition(new THREE.Vector3()).sub(cp).divideScalar(S).applyQuaternion(Fi), V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
    const hb = (n: string) => vrm.humanoid.getRawBoneNode(n as never), trunk = hb("hips") && hb("neck") ? M(hb("neck")!).y - M(hb("hips")!).y : 54 * (Math.abs(M(this.sides[0]!.arm).x) / 17);
    for (const sd of this.sides) {
      // 大きさの物差しは 3 つ（na-bey/gait-motion-lab と同じ分け方）：横＝肩幅（u）、縦＝胴の長さ（b。腰から首のつけ根まで 54 を 1 とする）、前後と細かいずれ＝その間（fz）
      const { sg } = sd, GL = M(sd.arm), u = Math.abs(GL.x) / 17, b = this.k.SCALE3 ? trunk / 54 : u, fz = this.k.SCALE3 ? Math.sqrt(u * b) : u, AC = GL.clone().add(V(-1.3 * fz * sg, 2.3 * b, -0.7 * fz)), SCr = AC.clone().sub(V((17 * u - 3 * fz) * sg, 2.4 * b, -6.7 * fz)), SC = this.k.PIVOT ? SCr : M(sd.clav);
      const REF = V(-sg * 6.7 * u, -7.25 * b, -6.96 * fz), cj = V(0, SCr.y - 1.4 * b, SCr.z - 6 * fz), C = V(0, cj.y - 6 * b, cj.z), rx = 19.3 * u, ry = 18 * b, c0 = AC.clone().add(REF), rz = -(c0.z - C.z) / Math.sqrt(1 - (c0.x / rx) ** 2 - ((c0.y - C.y) / ry) ** 2);
      this.scap.push({ SC, AC, GL, REF, C, rad: V(rx, ry, rz), pos: sd.clav.position.clone() });
    }
  }
  /** 見るための点（世界の場所）。左右それぞれ：鎖骨の付け根、鎖骨の先、腕の関節、肩甲骨が胸に触れる点 */
  readonly pts = [0, 1].map(() => [0, 1, 2, 3].map(() => new THREE.Vector3()));
  /** 胸の丸み（楕円体）の中心と半径。見るため */
  readonly thorax = { c: new THREE.Vector3(), r: new THREE.Vector3(), q: new THREE.Quaternion() };
  private readonly scap: { SC: THREE.Vector3; AC: THREE.Vector3; GL: THREE.Vector3; REF: THREE.Vector3; C: THREE.Vector3; rad: THREE.Vector3; pos: THREE.Vector3 }[] = [];
  private readonly v1 = new THREE.Vector3(); private readonly v2 = new THREE.Vector3(); private readonly v3 = new THREE.Vector3(); private readonly b1 = new THREE.Quaternion(); private readonly b2 = new THREE.Quaternion();
  private readonly bt = new THREE.Quaternion();  private readonly colTurn = new THREE.Quaternion(); private readonly colUp = new THREE.Quaternion();
  /** 肩甲骨つきの肩を 1 つ動かす。cp＝鎖骨の前後、ce＝鎖骨の上下、up＝肩甲骨の上向きの回り（度） */
  private moveScapula(n: number, cp: number, ce: number, up: number, f: THREE.Quaternion, fi: THREE.Quaternion, tilt = 0) {
    const { sg, clav, arm } = this.sides[n]!, sc = this.scap[n]!, { v1, v2, v3, b1, b2, a, c, p, r1, r2 } = this;
    const col = clav.parent!.name.startsWith("J_rig_clavicle") ? clav.parent! : null; if (col) col.quaternion.identity();
    clav.position.copy(sc.pos); (col ?? clav).updateWorldMatrix(false, true);
    const S = this.vrm.scene.getWorldScale(v1).x, cpos = this.chest.getWorldPosition(this.d), Wd = (v: THREE.Vector3, out: THREE.Vector3) => out.copy(v).multiplyScalar(S).applyQuaternion(f).add(cpos);
    // 鎖骨：付け根を中心に、前後と上下に回す。先（AC）の場所が決まる
    r1.setFromAxisAngle(Y, -sg * cp * RAD); r2.setFromAxisAngle(Z, sg * ce * RAD); r1.multiply(r2);
    const ac = v1.copy(sc.AC).sub(sc.SC).applyQuaternion(r1).add(sc.SC);
    if (col) this.colTurn.copy(f).multiply(r1).multiply(fi);
    // 肩甲骨：上向きの回りは腕の上げ方から。たて軸まわりの向きは、内側のふちの点が胸の丸みに乗るように二分法で解く
    b1.setFromAxisAngle(Z, sg * up * RAD);
    this.bt.setFromAxisAngle(X, -tilt * RAD); // 後ろへの傾き（上のふちが後ろへ）
    const err = (yaw: number) => { b2.setFromAxisAngle(Y, sg * yaw * RAD).premultiply(b1).multiply(this.bt); v2.copy(sc.REF).applyQuaternion(b2).add(ac).sub(sc.C); return (v2.x / sc.rad.x) ** 2 + (v2.y / sc.rad.y) ** 2 + (v2.z / sc.rad.z) ** 2 - 1; };
    let lo = -45, hi = 45, yaw: number; const e0 = err(lo), e1 = err(hi);
    if (e0 > 0 === e1 > 0) yaw = Math.abs(e0) < Math.abs(e1) ? lo : hi; else { const up0 = e0 > 0; for (let i = 0; i < 20; i++) { const m = (lo + hi) / 2; if (err(m) > 0 === up0) lo = m; else hi = m; } yaw = (lo + hi) / 2; }
    err(yaw); this.yaw[n] = yaw;
    // 肩の骨（肩甲骨の役）を、AC を中心に回して置く。腕の向きはもとのまま
    arm.getWorldQuaternion(a); clav.getWorldQuaternion(c); clav.parent!.getWorldQuaternion(p);
    r2.copy(f).multiply(b2).multiply(fi);
    const P = this.pts[n]!; Wd(sc.SC, P[0]!); Wd(ac, P[1]!); Wd(v3.copy(sc.REF).applyQuaternion(b2).add(ac), P[3]!);
    clav.getWorldPosition(v2).sub(Wd(sc.AC, v3)).applyQuaternion(r2).add(P[1]!);
    // 作り直し中のモデルには鎖骨の骨がある：付け根を中心に、同じだけ回す。肩の骨は、そのうえで世界の場所と向きから決め直す
    if (col) { col.parent!.getWorldQuaternion(this.colUp); col.quaternion.copy(this.colUp).invert().multiply(this.colTurn).multiply(this.colUp); col.updateWorldMatrix(false, true); col.getWorldQuaternion(p); }
    clav.position.copy(clav.parent!.worldToLocal(v2)); c.premultiply(r2); clav.quaternion.copy(p.invert()).multiply(c); arm.quaternion.copy(c.invert()).multiply(a);
    clav.updateWorldMatrix(false, true); arm.getWorldPosition(P[2]!);
    Wd(sc.C, this.thorax.c); this.thorax.r.copy(sc.rad).multiplyScalar(S); this.thorax.q.copy(f);
  }
  /** 肩甲骨のたて軸まわりの向き（度）。測るため */
  readonly yaw = [0, 0];

  /** 肩にかぶさる服と体の頂点を、胸の骨から肩の骨へ少し移す（肩が動くと胸の開き具合が変わるように） */
  private reweight() {
    const { vrm } = this, clavs = this.sides.map((s) => s.clav);
    vrm.scene.traverse((o) => {
      const m = o as THREE.SkinnedMesh; if (!m.isSkinnedMesh || !/NEMU_(Coat|Dress|Body|CoatGear)/.test(m.name)) return;
      const bones = m.skeleton.bones, ic = bones.indexOf(this.chest as THREE.Bone), is = clavs.map((b) => bones.indexOf(b as THREE.Bone)); if (ic < 0 || is[0]! < 0 || is[1]! < 0) return;
      const g = m.geometry, P = g.getAttribute("position"), I = g.getAttribute("skinIndex"), W = g.getAttribute("skinWeight");
      for (let v = 0; v < P.count; v++) {
        const x = P.getX(v), y = P.getY(v), share = smooth(Math.abs(x), 0.02, 0.075) * smooth(y, 0.8, 0.87) * (1 - smooth(y, 0.925, 0.955)) * this.k.CAP; if (share < 0.01) continue;
        const to = is[x > 0 ? 0 : 1]!;
        for (let s = 0; s < 4; s++) if (I.getComponent(v, s) === ic && W.getComponent(v, s) > 0) {
          const w = W.getComponent(v, s), move = w * share; let slot = -1;
          for (let t = 0; t < 4; t++) if (t !== s && (I.getComponent(v, t) === to || W.getComponent(v, t) === 0)) { slot = t; break; }
          if (slot < 0) break;
          W.setComponent(v, slot, (I.getComponent(v, slot) === to ? W.getComponent(v, slot) : 0) + move); I.setComponent(v, slot, to); W.setComponent(v, s, w - move); break;
        }
      }
      I.needsUpdate = true; W.needsUpdate = true;
    });
  }

  /** 前のコマで動かした肩の骨の場所を、もとへ戻す。体の骨を読む前（曲がる範囲の計算より前）に呼ぶ */
  reset() { for (const [n, sc] of this.scap.entries()) { const c = this.sides[n]!.clav, col = c.parent!.name.startsWith("J_rig_clavicle") ? c.parent! : null; if (col) col.quaternion.identity(); c.position.copy(sc.pos); (col ?? c).updateWorldMatrix(false, true); } }

  /** 体の骨が決まったあと、服の計算の前に呼ぶ */
  update() {
    const { k, q, f, fi, a, c, p, d, e, r1, r2 } = this; if (!k.ON) return;
    this.chest.getWorldQuaternion(q); this.vrm.scene.getWorldQuaternion(f); f.copy(q).multiply(fi.copy(this.rest).invert()); fi.copy(f).invert();
    for (const [n, { sg, clav, arm, fore, hand }] of this.sides.entries()) {
      // 腕がどちらへ伸びているかは、肩から「ひじと手首のまん中」への向きで見る（腕を組むときは上腕より前腕が前へ行くため）
      arm.getWorldPosition(d); fore.getWorldPosition(e); hand.getWorldPosition(this.h); e.lerp(this.h, k.REACH).sub(d).normalize().applyQuaternion(fi);
      const out = sg * e.x, up = e.y, fwd = e.z, flat = Math.hypot(out, fwd), el = Math.acos(clamp(-up, -1, 1)) / RAD, ang = Math.atan2(fwd, out) / RAD * flat;
      // ひじを深く折っているとき（手が肩や頭の近くにある）は、肩を動かさない。動かすと、手を保つためにひじがさらに深く折れて袖がはさまる
      arm.getWorldPosition(d); fore.getWorldPosition(this.e0); hand.getWorldPosition(this.h); const fold = 180 - this.u.copy(d).sub(this.e0).angleTo(this.w.copy(this.h).sub(this.e0)) / RAD, amp = 1 - smooth(fold, k.DEEP0, k.DEEP1);
      const ce = clamp((el - k.ELEV_FROM) * k.ELEV, 0, k.ELEV_MAX) * amp, lift = (v: number, per: number, max: number) => clamp(v * per, 0, max), cp = ((ang > 0 ? Math.min(ang * k.FRONT, k.PRO_MAX) : Math.max(ang * k.BACK, -k.RET_MAX)) - (lift(el, k.RET_EL, k.RET_EL_MAX) - lift(k.TREL ? 90 : 0, k.RET_EL, k.RET_EL_MAX)) * (ang > 0 ? 0.5 : 1)) * amp;
      this.now[n * 2] = cp; this.now[n * 2 + 1] = ce;
      hand.getWorldPosition(this.h0);
      if (k.SCAP) {
        // 基本の姿勢（腕を横にのばした形）のときを 0 として、そこからの差で動かす
        const t = k.TREL ? 90 : -1e9, ceT = clamp((t - k.ELEV_FROM) * k.ELEV, 0, k.ELEV_MAX), upR = clamp((el - k.ELEV_FROM) * k.UPR, 0, k.UP_MAX), upT = clamp((t - k.ELEV_FROM) * k.UPR, 0, k.UP_MAX);
        const ceRaw = clamp((el - k.ELEV_FROM) * k.ELEV, 0, k.ELEV_MAX);
        const ce2 = (ceRaw - ceT) * amp, up2 = (upR - upT) * amp, tl2 = (lift(el, k.TILT, k.TILT_MAX) - lift(k.TREL ? 90 : 0, k.TILT, k.TILT_MAX)) * amp; let g = 1;
        this.moveScapula(n, cp, ce2, up2, f, fi, tl2);
        // 手がもとの場所に届かなくなるなら、届く所まで肩の動きを弱める（動きは手の場所で作ってあるので、手を優先する）
        if (k.FIT && k.KEEP > 0) {
          const L = (arm.getWorldPosition(d).distanceTo(this.e0) + this.e0.distanceTo(this.h)) * 0.999, far = () => arm.getWorldPosition(d).distanceTo(this.h) > L;
          if (far()) { let lo = 0, hi = 1; this.moveScapula(n, 0, 0, 0, f, fi); if (far()) g = 0; else { for (let i = 0; i < 6; i++) { g = (lo + hi) / 2; this.moveScapula(n, cp * g, ce2 * g, up2 * g, f, fi, tl2 * g); if (far()) hi = g; else lo = g; } g = lo; this.moveScapula(n, cp * g, ce2 * g, up2 * g, f, fi, tl2 * g); } }
        }
        this.now[n * 2] = cp * g; this.now[n * 2 + 1] = ce2 * g;
      } else {
      arm.getWorldQuaternion(a); clav.getWorldQuaternion(c); clav.parent!.getWorldQuaternion(p);
      // 胸の向きを基準に、前後（たて軸まわり）と上下（前後軸まわり）に回す
      r1.setFromAxisAngle(Y, -sg * cp * RAD); r2.setFromAxisAngle(Z, sg * ce * RAD); r1.multiply(r2); r2.copy(f).multiply(r1).multiply(fi);
      c.premultiply(r2); clav.quaternion.copy(p.invert()).multiply(c); arm.quaternion.copy(c.invert()).multiply(a);
      clav.updateWorldMatrix(false, true);
      }
      // 手の場所を保つ（KEEP）：回る中心が動いた分だけ、腕を肩から回して手をもとの場所へ向ける。動きは手の場所で作ってあるため
      if (k.KEEP > 0) {
        const { h, h0, u, w } = this; hand.getWorldQuaternion(this.hq);
        // ひじの曲げを少し変えて、肩から手までの長さを合わせる
        arm.getWorldPosition(d); fore.getWorldPosition(e); hand.getWorldPosition(h); u.copy(d).sub(e); w.copy(h).sub(e);
        const l1 = u.length(), l2 = w.length(), want = clamp(h0.distanceTo(d), Math.abs(l1 - l2) + 1e-5, l1 + l2 - 1e-5), t0 = u.angleTo(w), t1 = Math.acos(clamp((l1 * l1 + l2 * l2 - want * want) / (2 * l1 * l2), -1, 1));
        u.cross(w); if (u.lengthSq() > 1e-10) { r1.setFromAxisAngle(u.normalize(), (t1 - t0) * k.KEEP); fore.getWorldQuaternion(a).premultiply(r1); arm.getWorldQuaternion(c); fore.quaternion.copy(c.invert()).multiply(a); fore.updateWorldMatrix(false, true); }
        // 腕を肩から回して、手をもとの場所へ向ける
        hand.getWorldPosition(h); h.sub(d); u.copy(h0).sub(d);
        if (h.lengthSq() > 1e-8 && u.lengthSq() > 1e-8) { r1.setFromUnitVectors(h.normalize(), u.normalize()); if (k.KEEP < 1) r1.slerp(r2.identity(), 1 - k.KEEP); arm.getWorldQuaternion(a).premultiply(r1); clav.getWorldQuaternion(c); arm.quaternion.copy(c.invert()).multiply(a); arm.updateWorldMatrix(false, true); }
        // ひじの場所は、もとの場所にいちばん近い向きへ（肩と手を結ぶ軸まわりに回す）。前腕の向きがなるべく変わらないように
        if (k.SWIVEL) { arm.getWorldPosition(d); hand.getWorldPosition(h); fore.getWorldPosition(e); h.sub(d).normalize(); u.copy(e).sub(d).addScaledVector(h, -u.copy(e).sub(d).dot(h)); w.copy(this.e0).sub(d).addScaledVector(h, -w.copy(this.e0).sub(d).dot(h));
          if (u.lengthSq() > 1e-8 && w.lengthSq() > 1e-8) { const sw = Math.atan2(h.dot(e.copy(u).cross(w)), u.dot(w)); r1.setFromAxisAngle(h, sw * k.SWIVEL); arm.getWorldQuaternion(a).premultiply(r1); clav.getWorldQuaternion(c); arm.quaternion.copy(c.invert()).multiply(a); arm.updateWorldMatrix(false, true); } }
        // 手の向きはもとのまま
        fore.getWorldQuaternion(c); hand.quaternion.copy(c.invert()).multiply(this.hq); hand.updateWorldMatrix(false, true);
      }
    }
  }
}

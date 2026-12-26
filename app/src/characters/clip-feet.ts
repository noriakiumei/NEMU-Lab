import * as THREE from "three";
import { legsOf, type Leg } from "./leap-feet";
import type { AnklePut } from "./gait";
import { Spring } from "./gaze";
import { soleOf, type Rig } from "./motion";

// 歩きの 1 周期（walk-clip.ts）で歩くとき、床についている足を、床の同じ場所に残す。
// 一定の速さで歩いているあいだは、周期そのものがすべらないので、ほとんど何もしない。
// 歩き出し・止まるところ・向きを変えるところは、立つ形と混ざって足がずれるので、その分だけ足首を戻して脚を解き直す。
//
// 長さはメートル。場所は、体を入れる入れ物（root）から見た x と z。

/** 足首を戻す量の上限。これより大きくずれたら、足がすべるほうを選ぶ（脚が伸びきらないように） */
const REACH = 0.14;
/** 足が浮いているあいだに、戻した分を消していくばねの時間（秒。小さいほど速い）と、速さの上限（メートル/秒） */
const RELEASE_TIME = 0.1;
const RELEASE_SPEED = 3;
/** 着いた足を、床の同じ場所に残しはじめるまでの時間（秒）。着いた瞬間に足をぴたっと止めると、ひざの角度がかくんと変わる */
const CATCH_TIME = 0.07;
/** 止まるとき、ずれがこれより小さければ、踏み直さずに寄せて立つ形にそろえる（メートル）と、寄せる速さ（1/秒） */
const EASE = 0.045;
const EASE_RATE = 12;
/** つま先がこれより上がっていたら（ラジアン）、かかとで立っているとみなす */
const ON_HEEL = 0.02;
/** ひざを伸ばしきらないために残す、脚の長さの割合 */
const KNEE_ROOM = 0.006;

/** ほかの足の運び（gait）から引き継いだ足首を、歩きの周期の形へ移す時間（秒） */
export const TAKE_TIME = 0.32;
/** 引き継いだ足を戻してよい量に足す余裕（メートル。周期の形へ移るあいだに足首が動く分） */
const TAKE_REACH = 0.1;

const smooth = (x: number) => {
  const k = Math.min(1, Math.max(0, x));
  return k * k * (3 - 2 * k);
};
const UP = new THREE.Vector3(0, 1, 0);

interface Foot {
  /** 足首を戻している量 */
  x: Spring;
  z: Spring;
  /** 床の同じ場所に残す度合い（0〜1） */
  hold: number;
  /** 前のコマの、かかとと、つま先の付け根の場所（戻す前） */
  heel: THREE.Vector3;
  ball: THREE.Vector3;
}

export class ClipFeet {
  private readonly legs: Leg[];
  private readonly toes: (THREE.Object3D | undefined)[];
  private readonly sole: NonNullable<Rig["sole"]>;
  private feet: Foot[] | null = null;
  private drop = 0;
  /** 最後に置いた足首の場所 */
  private last: THREE.Vector3[] | null = null;
  /** 引き継いだところからの時間と、引き継いだ足首（1 コマめで使う）、周期の形からの高さと向きのずれ */
  private took = TAKE_TIME;
  private from: readonly AnklePut[] | null = null;
  private readonly rest = [0, 1].map(() => ({ up: 0, turn: new THREE.Quaternion() }));
  /** 引き継いだ足を、次に上げるまで戻してよい量（左・右） */
  private reach = [REACH, REACH];

  constructor(rig: Rig, body: THREE.Object3D) {
    this.legs = legsOf(rig, body);
    this.toes = [rig.bones.leftToes, rig.bones.rightToes];
    this.sole = soleOf(rig);
  }

  reset() {
    this.feet = this.last = null;
    this.drop = 0;
    this.from = null;
    this.took = TAKE_TIME;
  }

  /** 足の運び（gait）から引き継ぐ：次の apply から、足首を from の場所と向きに置いて始め、周期の形へ移していく。drop はそのとき腰を下げていた量 */
  take(from: readonly AnklePut[], drop: number) {
    this.reset();
    if (from.length < 2) return;
    this.from = from;
    this.drop = drop;
    this.took = 0;
  }

  /** 足首を戻すのをやめる（腰の高さは、次の apply からなめらかに戻す） */
  loosen() {
    this.feet?.forEach((foot) => { foot.x.reset(); foot.z.reset(); });
  }

  /** 足を床に残すために、いま腰を下げている量 */
  get sunk(): number {
    return this.drop;
  }

  /** 歩き終わったときの足首の場所を渡して、忘れる（足の運び gait が、そこから続ける） */
  release(): THREE.Vector3[] | null {
    const last = this.last;
    this.reset();
    return last;
  }

  /**
   * 骨の角度を当てたあとに呼ぶ。yaw は体の向き、move はこのコマで足もとが動いた量、planted は左右の足が床についているか、stopping は着いて立つ形へ戻るところか。
   * 腰をさらに下げる量を返す
   */
  apply(root: THREE.Object3D, yaw: number, dt: number, move: { x: number; z: number }, planted: readonly boolean[], stopping = false): number {
    if (this.legs.length < 2) return 0;
    // 足もとが一度に大きく動いた（場所を置きかえた）ときは、足を残さない
    if (Math.hypot(move.x, move.z) > Math.max(0.2, 8 * dt)) this.reset();
    const facing = root.getWorldQuaternion(new THREE.Quaternion());
    const forward = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw)).applyQuaternion(facing);
    const taken = this.from;
    this.from = null;
    // 引き継いだ形の残り（1 から 0 へ）
    const left = 1 - smooth(this.took / TAKE_TIME);
    this.took += dt;
    const now = this.legs.map((leg, i) => {
      const world = leg.foot.getWorldPosition(new THREE.Vector3());
      const ankle = root.worldToLocal(world.clone());
      const turn = leg.foot.getWorldQuaternion(new THREE.Quaternion());
      // 骨には大きさの倍率がかかっていることがあるので、向きだけを使って足す
      const point = (forward: number) => root.worldToLocal(new THREE.Vector3(0, -this.sole.ankle, forward).applyQuaternion(turn).add(world));
      const front = new THREE.Vector3(0, 0, 1).applyQuaternion(turn);
      const heel = point(-this.sole.heel);
      const toe = this.toes[i];
      const ball = toe ? root.worldToLocal(toe.getWorldPosition(new THREE.Vector3())) : point(this.sole.toe * 0.6);
      const kept = this.rest[i];
      const own = facing.clone().invert().multiply(turn);
      if (taken) {
        kept.up = taken[i].at.y - ankle.y;
        kept.turn.copy(taken[i].turn).multiply(own.clone().invert());
      }
      if (left > 0) {
        // 足の向きの残りの分だけ、かかと・つま先の付け根も足首のまわりに回す
        const by = new THREE.Quaternion().slerp(kept.turn, left);
        for (const p of [heel, ball]) p.sub(ankle).applyQuaternion(by).add(ankle);
        turn.copy(facing).multiply(by).multiply(own);
        front.set(0, 0, 1).applyQuaternion(turn);
        ankle.y += kept.up * left;
      }
      return { ankle, turn, heel, ball, onHeel: front.y > ON_HEEL };
    });
    const feet = (this.feet ??= now.map(({ heel, ball }) => ({ x: new Spring(), z: new Spring(), hold: 1, heel, ball })));
    if (taken) {
      // 1 コマめ：引き継いだ場所に、このコマで足もとが動いた分だけ戻して置く
      now.forEach(({ ankle }, i) => {
        feet[i].x.reset(taken[i].at.x - ankle.x);
        feet[i].z.reset(taken[i].at.z - ankle.z);
      });
      this.reach = feet.map((foot) => Math.max(REACH, Math.hypot(foot.x.value, foot.z.value) + TAKE_REACH));
    }
    let need = 0;
    const targets = now.map((at, i) => {
      const foot = feet[i];
      if (planted[i]) {
        // 床についている点が、床の上で動いた分を戻す
        const [from, to] = at.onHeel ? [foot.heel, at.heel] : [foot.ball, at.ball];
        foot.hold = Math.min(1, foot.hold + dt / CATCH_TIME);
        let x = foot.x.value - (to.x - from.x + move.x) * smooth(foot.hold);
        let z = foot.z.value - (to.z - from.z + move.z) * smooth(foot.hold);
        if (stopping && Math.hypot(x, z) < EASE) {
          x *= Math.exp(-dt * EASE_RATE);
          z *= Math.exp(-dt * EASE_RATE);
        }
        const reach = this.reach[i];
        const over = Math.min(1, reach / Math.max(1e-6, Math.hypot(x, z)));
        foot.x.reset(x * over);
        foot.z.reset(z * over);
      } else {
        this.reach[i] = REACH;
        foot.hold = 0;
        foot.x.update(0, RELEASE_TIME, RELEASE_SPEED, dt);
        foot.z.update(0, RELEASE_TIME, RELEASE_SPEED, dt);
      }
      foot.heel = at.heel;
      foot.ball = at.ball;
      const target = at.ankle.clone();
      target.x += foot.x.value;
      target.z += foot.z.value;
      const hip = root.worldToLocal(this.legs[i].upper.getWorldPosition(new THREE.Vector3()));
      need = Math.max(need, this.legs[i].dropToReach(hip, target, KNEE_ROOM) * Math.min(1, Math.hypot(foot.x.value, foot.z.value) / 0.03));
      return target;
    });
    // 腰は、なめらかに下げる
    this.drop += (need - this.drop) * Math.min(1, dt * 14);
    const drop = this.drop;
    this.last = targets.map((target) => target.clone());
    this.legs.forEach((leg, i) => {
      if (drop < 1e-5 && Math.hypot(feet[i].x.value, feet[i].z.value) < 1e-5 && left === 0) return;
      leg.solve(root.localToWorld(targets[i].addScaledVector(UP, drop)), now[i].turn, forward, 1);
    });
    return drop;
  }
}

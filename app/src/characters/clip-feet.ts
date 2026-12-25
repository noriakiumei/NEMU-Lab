import * as THREE from "three";
import { legsOf, type Leg } from "./leap-feet";
import { soleOf, type Rig } from "./motion";

// 歩きの 1 周期（walk-clip.ts）で歩くとき、床についている足を、床の同じ場所に残す。
// 一定の速さで歩いているあいだは、周期そのものがすべらないので、ほとんど何もしない。
// 歩き出し・止まるところ・向きを変えるところは、立つ形と混ざって足がずれるので、その分だけ足首を戻して脚を解き直す。
//
// 長さはメートル。場所は、体を入れる入れ物（root）から見た x と z。

/** 足首を戻す量の上限。これより大きくずれたら、足がすべるほうを選ぶ（脚が伸びきらないように） */
const REACH = 0.14;
/** 足が浮いているあいだに、戻した分を消していく速さ（1/秒） */
const RELEASE = 14;
/** 止まるとき、ずれがこれより小さければ、踏み直さずに寄せて立つ形にそろえる（メートル）と、寄せる速さ（1/秒） */
const EASE = 0.045;
const EASE_RATE = 12;
/** つま先がこれより上がっていたら（ラジアン）、かかとで立っているとみなす */
const ON_HEEL = 0.02;
/** ひざを伸ばしきらないために残す、脚の長さの割合 */
const KNEE_ROOM = 0.006;

const UP = new THREE.Vector3(0, 1, 0);

interface Foot {
  /** 足首を戻している量 */
  x: number;
  z: number;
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

  constructor(rig: Rig, body: THREE.Object3D) {
    this.legs = legsOf(rig, body);
    this.toes = [rig.bones.leftToes, rig.bones.rightToes];
    this.sole = soleOf(rig);
  }

  reset() {
    this.feet = this.last = null;
    this.drop = 0;
  }

  /** 足首を戻すのをやめる（腰の高さは、次の apply からなめらかに戻す） */
  loosen() {
    this.feet?.forEach((foot) => { foot.x = foot.z = 0; });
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
      return { ankle, turn, heel, ball, onHeel: front.y > ON_HEEL };
    });
    const feet = (this.feet ??= now.map(({ heel, ball }) => ({ x: 0, z: 0, heel, ball })));
    let need = 0;
    const targets = now.map((at, i) => {
      const foot = feet[i];
      if (planted[i]) {
        // 床についている点が、床の上で動いた分を戻す
        const [from, to] = at.onHeel ? [foot.heel, at.heel] : [foot.ball, at.ball];
        foot.x -= to.x - from.x + move.x;
        foot.z -= to.z - from.z + move.z;
        if (stopping && Math.hypot(foot.x, foot.z) < EASE) {
          foot.x *= Math.exp(-dt * EASE_RATE);
          foot.z *= Math.exp(-dt * EASE_RATE);
        }
        const far = Math.hypot(foot.x, foot.z);
        if (far > REACH) {
          foot.x *= REACH / far;
          foot.z *= REACH / far;
        }
      } else {
        const keep = Math.exp(-dt * RELEASE);
        foot.x *= keep;
        foot.z *= keep;
      }
      foot.heel = at.heel;
      foot.ball = at.ball;
      const target = at.ankle.clone();
      target.x += foot.x;
      target.z += foot.z;
      const hip = root.worldToLocal(this.legs[i].upper.getWorldPosition(new THREE.Vector3()));
      need = Math.max(need, this.legs[i].dropToReach(hip, target, KNEE_ROOM) * Math.min(1, Math.hypot(foot.x, foot.z) / 0.03));
      return target;
    });
    // 腰は、なめらかに下げる
    this.drop += (need - this.drop) * Math.min(1, dt * 14);
    const drop = this.drop;
    this.last = targets.map((target) => target.clone());
    this.legs.forEach((leg, i) => {
      if (drop < 1e-5 && Math.hypot(feet[i].x, feet[i].z) < 1e-5) return;
      leg.solve(root.localToWorld(targets[i].addScaledVector(UP, drop)), now[i].turn, forward, 1);
    });
    return drop;
  }
}

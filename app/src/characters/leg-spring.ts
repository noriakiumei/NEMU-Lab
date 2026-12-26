import * as THREE from "three";
import { legsOf, type Leg } from "./leap-feet";
import { between, follow, rotation } from "./joint-spring";
import type { Rig } from "./motion";

// 脚を、重さのあるばねのようにつなぐ。
// 関節ごとに追いかけると、床についている足がすべるので、「腰の場所」と「足首の場所と向き」を追いかけて、ももとひざはそこから解き直す。
// 床で止まっている足は、追いかけても同じ場所のまま。着く足は、少し遅れてやわらかく着く。
//
// 長さはメートル。場所は、画面の中の場所（world）。

/** 歩くとき、ひざを伸ばしきらないために残す、脚の長さの割合。伸びきる手前では、腰や足が少し動いただけで、ひざが大きく動く */
const KNEE_ROOM = 0.004;
/** 伸ばして立つ形と同じだとみなす、計算の誤差（脚の長さの割合） */
const TOLERANCE = 1e-4;
/** 1 コマでこれより大きく動いたら（場所を置きかえた）、追いかけずに合わせる */
const JUMP = 0.25;
/** 追いかけるのをやめたときに、残ったずれを消す速さ（1/秒） */
const RELEASE = 20;
/** これより長くコマがあいたら（秒）、追いかけずに合わせる */
const GAP = 0.2;

interface Foot {
  /** いま見せている場所・向きと、動く速さ */
  at: THREE.Vector3;
  speed: THREE.Vector3;
  turn: THREE.Quaternion;
  spin: THREE.Vector3;
  /** 決めた場所からのずれ（場所と、向き） */
  off: THREE.Vector3;
  offTurn: THREE.Vector3;
}

const off = new THREE.Vector3();

export class LegSprings {
  private readonly legs: Leg[];
  /** 立っているときに残す、ひざの余裕（左・右） */
  private readonly rooms: number[];
  private readonly hips: THREE.Object3D | undefined;
  private readonly feet: Foot[];
  private readonly hip = new THREE.Vector3();
  private readonly hipOff = new THREE.Vector3();
  private readonly hipSpeed = new THREE.Vector3();
  private ground = 0;
  private root = 0;
  private fresh = true;

  constructor(rig: Rig, body: THREE.Object3D) {
    this.legs = legsOf(rig, body);
    this.hips = rig.bones.hips;
    // もともとひざを伸ばして立つ体では、そこまでは伸ばしてよい（止まっているときの形を変えない）
    this.rooms = this.legs.map((leg) => Math.min(KNEE_ROOM, (1 - leg.upper.getWorldPosition(new THREE.Vector3()).distanceTo(leg.foot.getWorldPosition(new THREE.Vector3())) / (leg.thigh + leg.shin)) - TOLERANCE));
    this.feet = this.legs.map(() => ({ at: new THREE.Vector3(), speed: new THREE.Vector3(), turn: new THREE.Quaternion(), spin: new THREE.Vector3(), off: new THREE.Vector3(), offTurn: new THREE.Vector3() }));
  }

  /**
   * 体の場所と骨の角度を決めきったあとに呼ぶ。rate はばねの速さ（1/秒）。null なら、決めた形をそのまま見せる。
   * ground は、体が乗っている高さ（跳んでいるあいだは、そのぶん上がる）。跳ぶ・落ちるときに足や腰が置いていかれないよう、ここから測った高さを追いかける。
   * root は、体を入れる入れ物の高さ。steps は足のばねの速さ（null なら、足は決めた場所のまま、腰だけを追いかける）。walking は歩いている度合い（0〜1）
   */
  apply(dt: number, rate: number | null, ground: number, root: number, steps: number | null, walking: number) {
    const { hips } = this;
    if (dt <= 0 || !hips?.parent || this.legs.length < 2) return;
    hips.updateWorldMatrix(true, false);
    const hip = hips.getWorldPosition(new THREE.Vector3());
    const goals = this.legs.map((leg) => ({
      at: leg.foot.getWorldPosition(new THREE.Vector3()),
      turn: leg.foot.getWorldQuaternion(new THREE.Quaternion()),
    }));
    // 体（root）が本当に動いた分だけ。動きを切りかえた瞬間は、ground だけが飛ぶことがある
    const rise = this.moved(ground - this.ground, root - this.root);
    this.ground = ground;
    this.root = root;
    this.hip.y += rise;
    for (const foot of this.feet) foot.at.y += rise;
    if (this.fresh || dt > GAP || hip.distanceTo(this.hip) > JUMP) {
      this.fresh = false;
      this.hip.copy(hip);
      this.hipOff.set(0, 0, 0);
      this.hipSpeed.set(0, 0, 0);
      this.feet.forEach((foot, i) => this.match(foot, goals[i], null));
      return;
    }
    if (rate === null) {
      // 追いかけるのをやめる：残っているずれは、短い時間で消す。また追いかけはじめるときに速さがつながるよう、いまの速さは測っておく
      const fade = Math.exp(-RELEASE * dt);
      hip.add(this.hipOff.multiplyScalar(fade));
      this.hipSpeed.copy(hip).sub(this.hip).divideScalar(dt);
      this.hip.copy(hip);
      let left = this.hipOff.length();
      this.feet.forEach((foot, i) => {
        const goal = goals[i];
        const turn = goal.turn.clone().premultiply(rotation(foot.offTurn.multiplyScalar(fade)));
        this.match(foot, { at: goal.at.clone().add(foot.off.multiplyScalar(fade)), turn }, dt);
        left = Math.max(left, foot.off.length(), foot.offTurn.length());
      });
      if (left > 1e-5) this.place(hip);
      return;
    }
    const up = this.hipOff.copy(this.hip).sub(hip);
    follow(up, this.hipSpeed, rate, dt);
    this.hip.copy(hip).add(up);
    this.feet.forEach((foot, i) => {
      const goal = goals[i];
      if (steps === null) {
        foot.off.set(0, 0, 0);
        foot.offTurn.set(0, 0, 0);
        this.match(foot, goal, dt);
        return;
      }
      off.copy(foot.at).sub(goal.at);
      follow(off, foot.speed, steps, dt);
      foot.off.copy(off);
      foot.at.copy(goal.at).add(off);
      between(goal.turn, foot.turn, off);
      follow(off, foot.spin, steps, dt);
      foot.offTurn.copy(off);
      foot.turn.copy(goal.turn).premultiply(rotation(off)).normalize();
    });
    // 足が届かないときは、腰を下げる
    this.legs.forEach((leg, i) => {
      const from = leg.upper.getWorldPosition(new THREE.Vector3());
      from.add(up);
      up.y -= leg.dropToReach(from, this.feet[i].at, THREE.MathUtils.lerp(this.rooms[i], KNEE_ROOM, walking));
    });
    this.place(hip.add(up));
  }

  /** 腰を hip に、足首を決めた場所に置く */
  private place(hip: THREE.Vector3) {
    const hips = this.hips!;
    hips.position.copy(hips.parent!.worldToLocal(hip));
    hips.updateWorldMatrix(false, true);
    this.legs.forEach((leg, i) => leg.nudge(this.feet[i].at, this.feet[i].turn));
  }

  /** 追いかけずに、決めた場所に合わせる。dt があれば、動いた速さも測る */
  private match(foot: Foot, goal: { at: THREE.Vector3; turn: THREE.Quaternion }, dt: number | null) {
    if (dt === null) {
      foot.off.set(0, 0, 0);
      foot.offTurn.set(0, 0, 0);
      foot.speed.set(0, 0, 0);
      foot.spin.set(0, 0, 0);
    } else {
      foot.speed.copy(goal.at).sub(foot.at).divideScalar(dt);
      between(foot.turn, goal.turn, foot.spin).divideScalar(dt);
    }
    foot.at.copy(goal.at);
    foot.turn.copy(goal.turn);
  }

  /** want と real が同じ向きのときだけ、小さいほう */
  private moved(want: number, real: number): number {
    return want * real <= 0 ? 0 : Math.sign(want) * Math.min(Math.abs(want), Math.abs(real));
  }

  reset() {
    this.fresh = true;
  }
}

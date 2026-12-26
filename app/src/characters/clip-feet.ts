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
/** 足が浮いているあいだに、足の向きを体の向きへ戻すばねの時間（秒）と、速さの上限（ラジアン/秒） */
const TURN_TIME = 0.1;
const TURN_RATE = 9;
/** 着いた足を、床の同じ場所に残しはじめるまでの時間（秒）。着いた瞬間に足をぴたっと止めると、ひざの角度がかくんと変わる */
const CATCH_TIME = 0.07;
/** 止まるとき、ずれがこれより小さければ、踏み直さずに寄せて立つ形にそろえる（メートル）と、寄せる速さ（1/秒） */
const EASE = 0.045;
const EASE_RATE = 12;
/** SMALL より小さい 1 歩では、足がこの高さ（メートル）まで上がるまでは、床に置いた場所と向きのまま運ばない */
const CLEAR = 0.012;
const SMALL = 0.9;
/** つま先がこれより上がっていたら（ラジアン）、かかとで立っているとみなす */
const ON_HEEL = 0.02;
/** ひざを伸ばしきらないために残す、脚の長さの割合 */
const KNEE_ROOM = 0.014;

/** ほかの足の運び（gait）から引き継いだ足首を、歩きの周期の形へ移す時間（秒） */
export const TAKE_TIME = 0.32;
/** 引き継いだ足を戻してよい量に足す余裕（メートル。周期の形へ移るあいだに足首が動く分） */
const TAKE_REACH = 0.1;

const smooth = (x: number) => {
  const k = Math.min(1, Math.max(0, x));
  return k * k * (3 - 2 * k);
};
const UP = new THREE.Vector3(0, 1, 0);

/**
 * ani_歩く の足の運びを、同じ形のまま小さくする（歩き出し・止まるところ）。脚の骨は、ふだんの大きさの形にしておく。
 * 関節の角度をそのまま小さくすると、ひざが曲がらずに足が床をこするので、足の場所で小さくする
 */
export interface StepSize {
  /** 1 歩の長さと足の傾き（1 が、ふだんの歩き） */
  size: number;
  /** 体に足してある骨盤の動きの大きさ（1 が、ふだんの歩き） */
  upper: number;
  /** 足を床から上げる高さ（1 が、ふだんの歩き） */
  lift: number;
  /** 立っているときの左右の足首の場所（足もとから見た値） */
  homes: readonly THREE.Vector3[];
  /** 止まる場所（足もとから見た値）と、左右の足をそこへ置く度合い（最後に着く足だけ。着いてから、ずらしてそろえなくてよいように） */
  stop: { x: number; z: number };
  last: readonly [number, number];
  /** ふだんの大きさの歩きで、骨盤が動く量（体の左・前・下。メートル）。体には upper を掛けた分だけ足してある */
  hips: { shift: number; slide: number; drop: number };
}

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
  /** 平らに置いた足の、床からつま先の付け根までの高さと、足首から前への長さ */
  private readonly balls: { up: number; along: number }[];
  private feet: Foot[] | null = null;
  private drop = 0;
  /** 前のコマの体の向きと、左右の足が床についているか */
  private faced: number | null = null;
  private on: readonly boolean[] = [];
  /** 床を離れるところで、まだ床の近くにあるか */
  private readonly stuck = [false, false];
  /** 最後に置いた足首の場所 */
  private last: THREE.Vector3[] | null = null;
  /** 引き継いだところからの時間と、引き継いだ足首（1 コマめで使う）、周期の形からの高さと向きのずれ */
  private took = TAKE_TIME;
  private from: readonly AnklePut[] | null = null;
  private readonly rest = [0, 1].map(() => ({ up: 0, turn: new THREE.Quaternion() }));
  /** 引き継いだところでの、もも・すねの向き（1 コマめで使う）と、骨のまわりのひねりの差（ラジアン） */
  private rolls: { was: THREE.Quaternion | null; by: number }[][] = [];
  /** 足の向きを、床に置いた向きに残している量（ラジアン） */
  private readonly yaws = [new Spring(), new Spring()];
  /** 引き継いだ足を、次に上げるまで戻してよい量（左・右） */
  private reach = [REACH, REACH];

  constructor(rig: Rig, body: THREE.Object3D) {
    this.legs = legsOf(rig, body);
    this.toes = [rig.bones.leftToes, rig.bones.rightToes];
    this.sole = soleOf(rig);
    this.balls = this.legs.map((leg, i) => {
      const at = this.toes[i]?.getWorldPosition(new THREE.Vector3()).sub(leg.foot.getWorldPosition(new THREE.Vector3()));
      return at ? { up: this.sole.ankle + at.y, along: at.z } : { up: 0, along: this.sole.toe * 0.6 };
    });
  }

  reset() {
    this.feet = this.last = null;
    this.drop = 0;
    this.faced = null;
    this.on = [];
    this.yaws.forEach((yaw) => yaw.reset());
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
    this.rolls = this.legs.map(({ upper, lower }) => [upper, lower].map((node) => ({ was: node.getWorldQuaternion(new THREE.Quaternion()), by: 0 })));
  }

  /** 引き継いだところから、もも・すねの、骨のまわりのひねりを left（1〜0）に合わせて移す。ひざと足首の場所は動かさない */
  private easeRoll(i: number, left: number) {
    const { upper, lower, foot } = this.legs[i];
    const rolls = this.rolls[i];
    if (!rolls) return;
    const nodes = [upper, lower, foot];
    const turns = nodes.map((node) => node.getWorldQuaternion(new THREE.Quaternion()));
    const at = nodes.map((node) => node.getWorldPosition(new THREE.Vector3()));
    nodes.forEach((node, n) => {
      const roll = rolls[n];
      if (roll) {
        const axis = at[n + 1].clone().sub(at[n]).normalize();
        if (roll.was) {
          const d = roll.was.multiply(turns[n].clone().invert());
          roll.by = 2 * Math.atan2(d.x * axis.x + d.y * axis.y + d.z * axis.z, d.w);
          roll.by = Math.atan2(Math.sin(roll.by), Math.cos(roll.by));
          roll.was = null;
        }
        turns[n].premultiply(new THREE.Quaternion().setFromAxisAngle(axis, roll.by * left));
      }
      node.quaternion.copy(node.parent!.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(turns[n]));
      node.updateMatrixWorld(true);
    });
  }

  /** 足首を戻すのをやめる（腰の高さは、次の apply からなめらかに戻す） */
  loosen() {
    this.feet?.forEach((foot) => { foot.x.reset(); foot.z.reset(); }); this.yaws.forEach((yaw) => yaw.reset());
  }

  /** 床についている足の向き（体の向きが yaw のとき） */
  plantedYaws(yaw: number): number[] {
    return this.yaws.filter((_, i) => this.on[i]).map((off) => yaw + off.value);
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
  apply(root: THREE.Object3D, yaw: number, dt: number, move: { x: number; z: number }, planted: readonly boolean[], stopping = false, step?: StepSize): number {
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
    // 体が向きを変えても、床についている足は、置いた向きのまま残す
    const turned = this.faced === null ? 0 : yaw - this.faced;
    this.faced = yaw;
    this.on = planted;
    const now = this.legs.map((leg, i) => {
      const world = leg.foot.getWorldPosition(new THREE.Vector3());
      const ankle = root.worldToLocal(world.clone());
      const turn = leg.foot.getWorldQuaternion(new THREE.Quaternion());
      // 骨には大きさの倍率がかかっていることがあるので、向きだけを使って足す
      const point = (forward: number) => root.worldToLocal(new THREE.Vector3(0, -this.sole.ankle, forward).applyQuaternion(turn).add(world));
      const front = new THREE.Vector3(0, 0, 1);
      const heel = point(-this.sole.heel);
      const toe = this.toes[i];
      const ball = toe ? root.worldToLocal(toe.getWorldPosition(new THREE.Vector3())) : point(this.sole.toe * 0.6);
      if (step) this.shorten(step, i, yaw, facing, ankle, turn, heel, ball);
      const low = step ? Math.min(heel.y, ball.y - this.balls[i].up) - (step.homes[i].y - this.sole.ankle) - step.hips.drop * step.upper : 0;
      const stuck = !!step && this.stuck[i] && step.size < SMALL && low < CLEAR * (1 - step.size);
      this.stuck[i] = planted[i] || stuck;
      const kept = this.rest[i];
      front.applyQuaternion(turn);
      const own = facing.clone().invert().multiply(turn);
      if (taken) {
        kept.up = taken[i].at.y - ankle.y;
        kept.turn.copy(taken[i].turn).multiply(own.clone().invert());
        const ahead = new THREE.Vector3(0, 0, 1);
        const was = ahead.clone().applyQuaternion(taken[i].turn);
        const is = ahead.applyQuaternion(own);
        const off = Math.atan2(was.x, was.z) - Math.atan2(is.x, is.z);
        this.yaws[i].reset(Math.atan2(Math.sin(off), Math.cos(off)));
        // 横の向きのずれは、足が床にあるあいだ残すので、ここには傾きだけを入れる
        kept.turn.premultiply(new THREE.Quaternion().setFromAxisAngle(UP, -this.yaws[i].value));
      } else if (planted[i] || stuck) this.yaws[i].reset(this.yaws[i].value - turned);
      else this.yaws[i].update(0, TURN_TIME, TURN_RATE, dt);
      const aside = this.yaws[i].value;
      if (left > 0 || aside !== 0) {
        // 足の向きの残りの分だけ、かかと・つま先の付け根も足首のまわりに回す
        const by = new THREE.Quaternion().setFromAxisAngle(UP, aside).multiply(new THREE.Quaternion().slerp(kept.turn, left));
        for (const p of [heel, ball]) p.sub(ankle).applyQuaternion(by).add(ankle);
        turn.copy(facing).multiply(by).multiply(own);
        front.set(0, 0, 1).applyQuaternion(turn);
        ankle.y += kept.up * left;
      }
      return { ankle, turn, heel, ball, stuck, onHeel: front.y > ON_HEEL };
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
      // 小さい 1 歩では、足がまだ床から離れていないあいだに、向きや場所を戻さない（床をこする）
      if (planted[i] || at.stuck) {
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
      need = Math.max(need, this.legs[i].dropToReach(hip, target, KNEE_ROOM) * Math.min(1, Math.hypot(foot.x.value, foot.z.value) / 0.03 + (step ? Math.abs(1 - step.size) * 4 : 0)));
      return target;
    });
    // 腰は、なめらかに下げる
    this.drop += (need - this.drop) * Math.min(1, dt * 14);
    const drop = this.drop;
    this.last = targets.map((target) => target.clone());
    this.legs.forEach((leg, i) => {
      if (!step && drop < 1e-5 && this.yaws[i].value === 0 && Math.hypot(feet[i].x.value, feet[i].z.value) < 1e-5 && left === 0) return;
      // ひざは、体の向きと足の向きのあいだへ曲げる（gait と同じ）
      const knee = forward.clone().applyAxisAngle(UP, this.yaws[i].value / 2);
      leg.solve(root.localToWorld(targets[i].addScaledVector(UP, drop)), now[i].turn, knee, 1);
      if (left > 0) this.easeRoll(i, left);
    });
    return drop;
  }

  /** 足首・かかと・つま先の付け根の場所と足の向きを、step の大きさの 1 歩のものに変える */
  private shorten(step: StepSize, i: number, yaw: number, facing: THREE.Quaternion, ankle: THREE.Vector3, turn: THREE.Quaternion, heel: THREE.Vector3, ball: THREE.Vector3) {
    const { size, lift, upper, hips } = step;
    const home = step.homes[i];
    const floor = home.y - this.sole.ankle;
    const thick = this.balls[i].up;
    // 足の裏のいちばん低いところの、床からの高さ（ふだんの大きさの歩きで。このあと腰を下げる分を引く）
    const full = Math.min(heel.y, ball.y - thick) - floor - hips.drop;
    // 体の向きに平らに置いた足との間で、傾きを小さくする
    const flat = facing.clone().multiply(new THREE.Quaternion().setFromAxisAngle(UP, yaw));
    const was = facing.clone().invert().multiply(turn).invert();
    turn.copy(flat.slerp(turn, Math.min(1, size)));
    const by = facing.clone().invert().multiply(turn).multiply(was);
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const rest = 1 - upper;
    // 体には upper の分だけ寄せてあるので、残りを足してから小さくする
    const x = home.x + (ankle.x + (hips.shift * c + hips.slide * s) * rest - home.x) * size;
    const z = home.z + (ankle.z + (hips.slide * c - hips.shift * s) * rest - home.z) * size;
    for (const p of [heel, ball]) p.sub(ankle).applyQuaternion(by);
    const y = floor + full * lift + hips.drop * upper - Math.min(heel.y, ball.y - thick);
    ankle.set(x, y, z);
    for (const p of [heel, ball]) p.add(ankle);
    const last = step.last[i];
    if (last <= 0) return;
    // 床につくところが、止まって立ったときの場所に来るようにする
    const onHeel = new THREE.Vector3(0, 0, 1).applyQuaternion(turn).y > ON_HEEL;
    const along = onHeel ? -this.sole.heel : this.balls[i].along;
    const on = onHeel ? heel : ball;
    const shift = new THREE.Vector3(home.x + step.stop.x + s * along - on.x, 0, home.z + step.stop.z + c * along - on.z).multiplyScalar(last);
    for (const p of [ankle, heel, ball]) p.add(shift);
  }
}
